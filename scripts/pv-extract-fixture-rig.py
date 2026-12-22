"""Real-browser extraction rig: drives a PACKAGED PageVoice build in Chromium
against the local fixture pages in scripts/fixtures/ and asserts the FULL
extracted article text through the real `getArticleData` popup message
(12 pages: 9 with exact expected text, content-visibility-auto guarded by
its closing sentence and block count, verse-inline by three rule checks).

Technique (same as the review's pv-page-extract-saved.py): the unpacked
extension is loaded with --load-extension, a fixture page is served on
127.0.0.1, all other requests are blocked, and the popup context calls
chrome.tabs.sendMessage({action:"getArticleData"}) against the page tab.

Expected texts: identical to the v2.2.10 output for short-article-wrapper,
copyright-mid, br-lines and hidden-inline; identical to this PR's own output
for classless-divs, div-no-punctuation and nested-div-article (2.2.10
wrongly read the menu/footer or missed the fourth block there); verse-inline
must read "1 In the beginning" with the space and no copyright block.

Usage:
  PYTHONPATH= E=<evidence dir> W=<unpacked extension dir> \
    python3 -u scripts/pv-extract-fixture-rig.py
Exit code 0 only when every page passes.
"""
import functools
import http.server
import json
import os
import pathlib
import sys
import threading

from playwright.sync_api import sync_playwright

root = pathlib.Path(os.environ["W"])
fixtures = pathlib.Path(__file__).resolve().parent / "fixtures"
out = pathlib.Path(os.environ["E"])

EXPECTED = {
    "short-article-wrapper":
        "The beans went in on Tuesday. Rain followed for two days, which saved me the watering.\n\n"
        "The first broad beans are up. So are the weeds between them.",
    "copyright-mid":
        "The library keeps a register of every photograph it is allowed to reproduce. Each entry "
        "names the owner, the date and the terms of use.\n\n"
        "Most items arrive with clear paperwork. A few come from estate sales, where the paper "
        "trail stops at an auction catalogue.\n\n"
        "Copyright in a photograph lasts for seventy years after the photographer's death in most "
        "of Europe. That single rule settles most of the uncertain cases on the register.\n\n"
        "The remainder are images the library itself has licensed under a standing agreement with "
        "the collecting society, renewed every spring.\n\n"
        "Work on the register continues through the winter. Two volunteers check a hundred entries a week.",
    "br-lines":
        "The first address is written on the back of a photograph. It reads as follows, with each "
        "part on its own line.\n14 Harbour Row\nPorthleven\nCornwall\n\n"
        "The second is typed on a card that was kept in a drawer for forty years. Nobody in the "
        "house remembers who wrote it.",
    "hidden-inline":
        "Day tickets cost twelve pounds for adults.\n\nChildren under twelve come in free.",
    "classless-divs":
        "A quiet week on the canal\n\n"
        "The lock keeper retired on Friday. Nobody applied for the job, so the lock is worked by "
        "whoever arrives first. Regulars take turns with the windlass and keep a note of the water "
        "level on the hut door.\n\n"
        "Boats queue at noon while a holidaymaker learns the paddles. Everyone helps, and nobody "
        "minds the wait. By evening the queue is gone and the hut door carries a new number.",
    "div-no-punctuation":
        "Tent, two sleeping mats and a tarpaulin for the porch\n\n"
        "Stove, fuel, a lighter and one pan with a lid\n\n"
        "Water for two days and a filter for the stream\n\n"
        "Map, compass and a head torch with spare cells",
    "nested-div-article":
        "The harbour opens at six, and by half past the first boats are already back with the "
        "night's catch. Gulls line the roof of the ice house, waiting for whatever falls from the "
        "sorting tables.\n\n"
        "Marta has worked the quay for eleven years. She can tell by the weight of a crate whether "
        "the fish came from the northern banks or from the shallower water near the point.\n\n"
        "Prices are set before the sun is fully up. A chalkboard by the scale carries the "
        "morning's numbers, rewritten twice before eight.\n\n"
        "By nine the stalls are quiet again, and the boats go out a second time.",
    "hidden-visibility":
        "Day tickets cost twelve pounds for adults.\n\n"
        "The winter timetable lists two sailings a day, and the office keeps notes in a drawer by the door.\n\n"
        "A third paragraph is here so that the article has enough ordinary rows to be read from the first "
        "sentence to the last one without any trouble.",
    "inline-block":
        "Glued letters: abc and a pill pill here.\n\n"
        "Second paragraph: the ferry leaves at nine and returns before the afternoon tide uncovers the slipway.\n\n"
        "Third paragraph: tickets are sold at the kiosk beside the fish market until half past eight in the evening.",
}


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):  # noqa
        pass


def main():
    with sync_playwright() as p:
        c = p.chromium.launch_persistent_context(
            str(out / "profile"), channel="chromium", headless=True,
            ignore_default_args=["--disable-extensions"],
            args=["--disable-extensions-except=" + str(root), "--load-extension=" + str(root)])
        c.set_default_timeout(8000)
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(fixtures)))
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        base = "http://127.0.0.1:" + str(httpd.server_port)
        sw = next((w for w in c.service_workers if w.url.endswith("/background.js")), None) or \
            c.wait_for_event("serviceworker", predicate=lambda w: w.url.endswith("/background.js"))
        version = json.loads((root / "manifest.json").read_text())["version"]
        assert sw.evaluate("chrome.runtime.getManifest().version") == version
        sw.evaluate("chrome.storage.sync.set({engine:'local',highlightEnabled:true,speed:1.5})")
        doc = c.pages[0]
        pop = c.new_page()
        pop.goto(sw.url.replace("background.js", "popup.html"))

        def wait(fn, seconds=10):
            end = __import__("time").monotonic() + seconds
            while __import__("time").monotonic() < end:
                v = fn()
                if v:
                    return v
                pop.wait_for_timeout(60)
            raise AssertionError("timeout in extraction rig")

        wait(lambda: pop.evaluate("currentEngine==='local' && !!document.querySelector('#playBtn')"))
        failed = []
        for page, expected in EXPECTED.items():
            doc.goto(base + "/" + page + ".html")
            doc.bring_to_front()
            tab = wait(lambda: pop.evaluate(
                "async()=> (await chrome.tabs.query({active:true,currentWindow:true}))[0].id"))
            text = pop.evaluate(
                "async tid => (await chrome.tabs.sendMessage(tid, {action:'getArticleData'})).text", tab)
            (out / "extract-rig" / page).mkdir(parents=True, exist_ok=True)
            (out / "extract-rig" / page / "extracted.txt").write_text(text or "")
            ok = text == expected
            print("  ", "PASS" if ok else "FAIL", "extract", page, "-", len(text or ""), "chars")
            if not ok:
                print("      expected:", json.dumps(expected[:120]), "…")
                print("      actual:  ", json.dumps((text or "")[:120]), "…")
                failed.append(page)

        # A content-visibility:auto section far below the first screen is
        # rendered text for innerText — the { visibilityProperty: true }
        # option in isRendered() must not start dropping it. Guard: the
        # article still ends with its last sentence and keeps all 29 blocks.
        doc.goto(base + "/content-visibility-auto.html")
        doc.bring_to_front()
        tab = wait(lambda: pop.evaluate(
            "async()=> (await chrome.tabs.query({active:true,currentWindow:true}))[0].id"))
        cv_text = pop.evaluate(
            "async tid => (await chrome.tabs.sendMessage(tid, {action:'getArticleData'})).text", tab)
        (out / "extract-rig" / "content-visibility-auto").mkdir(parents=True, exist_ok=True)
        (out / "extract-rig" / "content-visibility-auto" / "extracted.txt").write_text(cv_text or "")
        blocks = (cv_text or "").split("\n\n")
        cv_checks = [
            ("ends with the closing sentence",
             (cv_text or "").rstrip().endswith("this closing sentence ends the article about the storm.")),
            ("keeps all 29 paragraph blocks", len(blocks) == 29),
        ]
        for name, ok in cv_checks:
            print("  ", "PASS" if ok else "FAIL", "extract content-visibility-auto -", name,
                  f"({len(cv_text or '')} chars, {len(blocks)} blocks)")
        if not all(ok for _, ok in cv_checks):
            failed.append("content-visibility-auto")

        # Verse-style row: the number must be separated from the verse text
        # and the copyright block must stay out of the read text.
        doc.goto(base + "/verse-inline.html")
        doc.bring_to_front()
        tab = wait(lambda: pop.evaluate(
            "async()=> (await chrome.tabs.query({active:true,currentWindow:true}))[0].id"))
        text = pop.evaluate(
            "async tid => (await chrome.tabs.sendMessage(tid, {action:'getArticleData'})).text", tab)
        (out / "extract-rig" / "verse-inline").mkdir(parents=True, exist_ok=True)
        (out / "extract-rig" / "verse-inline" / "extracted.txt").write_text(text or "")
        checks = [
            ("starts at the chapter content", (text or "").startswith("The Word Became Flesh")),
            ("verse 1 number separated from the verse text",
             "1 In the beginning was the Word" in (text or "") and "1In" not in text),
            ("the copyright block is never read",
             "Bible Society" not in text and "All rights reserved" not in text),
        ]
        for name, ok in checks:
            print("  ", "PASS" if ok else "FAIL", "extract verse-inline -", name)
        if not all(ok for _, ok in checks):
            failed.append("verse-inline")
        c.close()
        httpd.shutdown()
    print("RESULT", "PASS" if not failed else "FAIL", "extraction rig failed:", failed,
          "| build:", root, "version:", version)
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
