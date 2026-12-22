"""Standalone rig for issue #74: drives a PACKAGED build against a local
fixture page modelled on the owner's saved copy of the real bible.com reader
(div[chapter-content] > chapter div[data-usfm] > paragraph divs holding
inline verse spans of label+content siblings; version-copyright block as the
first three <p> in document order; "Verses n-m" labels in section>ul>li>p
inside an aside; header/nav/aside/footer landmarks). Wording is public-domain
(KJV). bible.com itself is not loaded (image CAPTCHA for automated browsers).

Cases
  play       popup Play -> the read starts at the chapter content, verse
             numbers are separated from the verse text, the copyright block
             is never spoken and never highlighted, highlighting follows
  rfh_verse  page Play, then Read-from-here on verse 2 -> reading replaces it
             at the selected verse and the highlight follows
  br_hidden  ordinary page with a <br> inside a paragraph and a hidden span
             (scripts/fixtures/br-hidden-highlight.html): the sentence after
             the <br> highlights on its own words, the hidden sentence is
             never spoken or highlighted
  vis_ib     ordinary page with a visibility:hidden span and an inline-block
             glued word (scripts/fixtures/vis-ib-hidden.html): the hidden
             sentence is never spoken or highlighted, and "abc" stays inside
             its sentence as one word

Usage:
  PYTHONPATH= E=<evidence dir> W=<unpacked extension dir> \
    python3 -u scripts/pv-verse-fixture-rig.py play rfh_verse br_hidden vis_ib
Exit code 0 only when every check passes.
"""
import functools
import http.server
import json
import os
import pathlib
import sys
import tempfile
import threading
import time
import traceback

from playwright.sync_api import sync_playwright

e = pathlib.Path(os.environ["E"])
root = os.environ["W"]
contexts = {}


def verse(n, text):
    return (f'<span data-usfm="JHN.1.{n}" id="JHN.1.{n}" class="hash_verse">'
            f'<span class="hash_label">{n}</span>'
            f'<span class="hash_content">{text}</span></span>')


COPYRIGHT = [
    "The Holy Bible, a Modern Language Version(r) NIV(r)",
    "Copyright (c) 1973, 1978, 1984, 2011 by a Bible Society(r)",
    "Used by Permission of a Bible Society(r) All rights reserved worldwide.",
]

HTML = f"""<!doctype html><html><head><title>John 1 | Bible</title></head><body>
<header><nav><p>Bible reading plans and daily verses for everyone.</p></nav></header>
<nav class="menu-list"><p>Home</p><p>Bible</p><p>Verse of the Day</p><p>Videos</p><p>Plans</p></nav>
<aside class="reading-plan"><section><ul><li><p>Verses 1-5</p></li><li><p>Verses 6-12</p></li></ul></section></aside>
<aside class="plans-panel"><p>More reading plans and devotionals for every week.</p></aside>
<main id="main"><h1>John 1</h1>
<div class="hash_version-copyright"><div>{"".join(f"<p>{p}</p>" for p in COPYRIGHT)}</div></div>
<div chapter-content><div class="hash_book"><div class="hash_chapter" data-usfm="JHN.1">
<div class="hash_label">1</div>
<div class="hash_s1">The Word Became Flesh</div>
<div class="hash_p"> {verse(1, "In the beginning was the Word, and the Word was with God, and the Word was God.")} {verse(2, "The same was in the beginning with God.")} </div>
<div class="hash_s1">John Testifies About the Light</div>
<div class="hash_p"> {verse(3, "All things were made by him; and without him was not any thing made that was made.")} {verse(4, "In him was life; and the life was the light of men.")} </div>
</div></div></div></main>
<footer><p>These are our contact details and privacy terms.</p></footer></body></html>"""


class Child(object):
    """Non-flattened CDP child session riding on a Playwright session."""

    def __init__(self, cdp, target_id):
        self.cdp, self.n, self.pending = cdp, 0, {}
        self.sid = cdp.send("Target.attachToTarget", {"targetId": target_id, "flatten": False})["sessionId"]
        cdp.on("Target.receivedMessageFromTarget", self._on_msg)

    def _on_msg(self, ev):
        if ev.get("sessionId") != self.sid:
            return
        try:
            msg = json.loads(ev["message"])
        except Exception:  # noqa: BLE001
            return
        if "id" in msg:
            self.pending[msg["id"]] = msg
        elif msg.get("method") == "Runtime.consoleAPICalled":
            print("   [offscreen]", json.dumps(msg["params"]["args"])[:300])

    def eval(self, expr):
        self.n += 1
        mid = self.n
        self.cdp.send("Target.sendMessageToTarget",
                      {"targetId": None, "sessionId": self.sid,
                       "message": json.dumps({"id": mid, "method": "Runtime.evaluate",
                                              "params": {"expression": expr, "returnByValue": True,
                                                         "awaitPromise": True}})})
        deadline = time.monotonic() + 8
        while mid not in self.pending:
            if time.monotonic() > deadline:
                raise TimeoutError("offscreen eval timeout: " + expr[:80])
            self.cdp.send("Runtime.evaluate", {"expression": "1", "returnByValue": True})
        return self.pending.pop(mid).get("result", {}).get("result", {}).get("value")


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):  # noqa
        pass


def main(cases):
    def find_offscreen(cdp):
        for t in cdp.send("Target.getTargets")["targetInfos"]:
            if t["url"].endswith("/offscreen.html"):
                return t["targetId"]
        return None

    def ext_context():
        for cid, ctx in list(contexts.items()):
            if str(ctx.get("origin", "")).startswith("chrome-extension://"):
                return cid
        return None

    def scenario(case):
        child = [None]

        def off_eval(expr):
            return child[0].eval(expr)

        def ensure_child(cdp, pop):
            try:
                if child[0] and child[0].eval("typeof proof!=='undefined' && Array.isArray(proof.spoken)") is True:
                    return
            except Exception:  # noqa: BLE001
                pass
            child[0] = Child(cdp, wait(lambda: find_offscreen(cdp), pop))
            off_eval("""(()=>{window.proof={spoken:[],play:[]};const speak=speechSynthesis.speak.bind(speechSynthesis);
              speechSynthesis.speak=u=>{proof.spoken.push(u.text);speak(u)};
              chrome.runtime.onMessage.addListener(m=>{if(m.target==='offscreen'&&m.type==='play')proof.play.push([m.payload.startChunk||0,m.payload.text.slice(0,40)])});
              return true})()""")

        def wait(fn, pop, seconds=15):
            end = time.monotonic() + seconds
            while time.monotonic() < end:
                result = fn()
                if result:
                    return result
                pop.wait_for_timeout(60)
            raise AssertionError("timeout: " + getattr(fn, "__name__", str(fn)))

        def speaking():
            try:
                return off_eval("speechSynthesis.speaking && !speechSynthesis.paused && currentState===\"playing\" && proof.spoken.length>0")
            except Exception:  # noqa: BLE001
                return False

        def active(page):
            page.bring_to_front()
            assert pop.evaluate("async()=> (await chrome.tabs.query({active:true,currentWindow:true}))[0].url") == page.url

        def popup_play(pop, sw, cdp, doc):
            pop.goto(sw.url.replace("background.js", "popup.html"))
            wait(lambda: pop.evaluate("currentEngine==='local' && !!document.querySelector('#playBtn') && !document.querySelector('#playBtn').disabled"), pop)
            active(pop)
            active(doc)
            print("  popup:", pop.evaluate("document.querySelector('#playBtn').title"), "|",
                  pop.evaluate("articleTitle.textContent"))
            sw.evaluate("ensureOffscreenDocument()")
            ensure_child(cdp, pop)
            off_eval("(()=>{proof.spoken=[];proof.play=[];return 1})()")
            pop.eval_on_selector("#playBtn", "el=>el.click()")
            wait(lambda: off_eval("proof.play.length") >= 1, pop)

        with tempfile.TemporaryDirectory() as profile:
            c = p.chromium.launch_persistent_context(
                profile, channel="chromium", headless=True, ignore_default_args=["--disable-extensions"],
                args=["--disable-extensions-except=" + root, "--load-extension=" + root])
            c.set_default_timeout(8000)
            try:
                pop = c.pages[0]
                doc = c.new_page()
                cdp = c.new_cdp_session(pop)
                doc.goto(base + ("/br-hidden.html" if case == "br_hidden"
                                 else "/vis-ib.html" if case == "vis_ib" else "/verse.html"))
                sw = next((w for w in c.service_workers if w.url.endswith("/background.js")), None) or \
                    c.wait_for_event("serviceworker", predicate=lambda w: w.url.endswith("/background.js"))
                expected_version = json.loads(pathlib.Path(root, "manifest.json").read_text())["version"]
                assert sw.evaluate("chrome.runtime.getManifest().version") == expected_version
                sw.evaluate("chrome.storage.sync.set({engine:'local',highlightEnabled:true,speed:1.5})")
                sw.evaluate("ensureOffscreenDocument()")
                ensure_child(cdp, pop)

                doc_cdp = c.new_cdp_session(doc)
                doc_cdp.on("Runtime.executionContextCreated", lambda ev: contexts.__setitem__(ev["context"]["id"], ev["context"]))
                doc_cdp.send("Runtime.disable")
                doc_cdp.send("Runtime.enable")
                for _ in range(20):
                    pop.wait_for_timeout(100)
                    if ext_context():
                        break
                wait(ext_context, pop)
                assert doc.evaluate("""(()=>{window.trace=[];
                  new MutationObserver(()=>{const spans=[...document.querySelectorAll('span[data-pv-si].pv-active')];
                  if(spans.length&&trace.at(-1)?.[0]!==spans[0].dataset.pvSi)trace.push([spans[0].dataset.pvSi,spans.map(x=>x.textContent).join('').trim()]);})
                  .observe(document.body,{subtree:true,attributes:true,childList:true});return 1})()""") == 1

                def snapshot():
                    return {"spoken": off_eval("proof.spoken.slice(0,2)"),
                            "spoken_all": off_eval("proof.spoken.join(' | ')"),
                            "play": off_eval("proof.play.slice(-1)[0]"),
                            "highlight": doc.evaluate("trace.slice(0,8)"),
                            "notice_spans": doc.evaluate("[...document.querySelectorAll('.hash_version-copyright span[data-pv-si]')].length"),
                            "span_heads": doc.evaluate("[...document.querySelectorAll('span[data-pv-si]')].sort((a,b)=>+a.dataset.pvSi-+b.dataset.pvSi).map(s=>s.dataset.pvSi+':'+s.textContent.slice(0,20))")}

                if case == "play":
                    popup_play(pop, sw, cdp, doc)
                    wait(speaking, pop)
                    doc.wait_for_timeout(500)
                    snap = snapshot()
                    print(" ", case, json.dumps({k: v for k, v in snap.items() if k != "spoken_all"}, ensure_ascii=False)[:900])

                    def ended():
                        try:
                            return off_eval("currentState") == "stopped"
                        except Exception:  # noqa: BLE001
                            return find_offscreen(cdp) is None
                    wait(ended, pop, seconds=120)
                    doc.wait_for_timeout(300)
                    snap["spoken_all"] = " ".join(snap.get("spoken_all", "").split())
                    checks = [
                        ("page Play starts at the chapter content",
                         snap["spoken"][0].startswith("The Word Became Flesh") and snap["play"][0] == 0),
                        ("the read text carries verse 1 with the number separated",
                         "1 In the beginning was the Word, and the Word was with God" in snap["spoken"][0]
                         and "1In" not in snap["spoken"][0]),
                        ("highlight starts on the chapter content",
                         bool(snap["highlight"]) and snap["highlight"][0][1].startswith("The Word Became Flesh")
                         and "In the beginning was the Word" in snap["highlight"][0][1]),
                        ("highlight follows the speech",
                         any("The same was in the beginning" in h[1] or "All things were made" in h[1]
                             for h in doc.evaluate("trace"))),
                        ("the copyright block is never spoken",
                         "Bible Society" not in snap["spoken_all"] and "All rights reserved" not in snap["spoken_all"]),
                        ("the copyright block never highlights",
                         snap["notice_spans"] == 0 and not any("Bible Society" in h[1] for h in doc.evaluate("trace"))),
                        ("verse label and content spans are separate, never glued",
                         any(h == "0:1" for h in snap["span_heads"])
                         and any(h.startswith("0:In the beginning was") for h in snap["span_heads"])
                         and all("1In" not in h for h in snap["span_heads"])),
                    ]
                elif case == "rfh_verse":
                    popup_play(pop, sw, cdp, doc)
                    wait(speaking, pop)
                    doc.wait_for_timeout(400)
                    first = snapshot()
                    selected = doc.evaluate(
                        "()=>{const w=document.createTreeWalker(document.querySelector('main'),NodeFilter.SHOW_TEXT);let t;"
                        "while((t=w.nextNode())){const i=t.textContent.indexOf('The same was in the beginning with God');"
                        "if(i>=0){getSelection().setBaseAndExtent(t,i,t,Math.min(i+38,t.textContent.length));break;}}"
                        "return String(getSelection())}")
                    bubble = doc.locator("#__pagevoice_read_hint__")
                    bubble.wait_for()
                    doc.wait_for_timeout(120)
                    label = bubble.inner_text()
                    bubble.click()
                    print(" ", case, "selected:", repr(selected), "| bubble:", label.replace("\n", " "))
                    wait(lambda: off_eval("proof.play.length") >= 2, pop)
                    wait(speaking, pop)
                    doc.wait_for_timeout(400)
                    second = snapshot()
                    print(" ", case, "rfh", json.dumps({k: v for k, v in second.items() if k != "spoken_all"}, ensure_ascii=False)[:900])
                    checks = [
                        ("page Play starts at the chapter content",
                         first["spoken"][0].startswith("The Word Became Flesh")),
                        ("read-from-here starts at the selected verse",
                         any(s.startswith("2 The same was in the beginning with God") for s in second["spoken"])),
                        ("highlight follows the read-from-here speech",
                         any("The same was in the beginning" in h[1] for h in doc.evaluate("trace"))),
                        ("the copyright block is still never spoken",
                         "Bible Society" not in second["spoken_all"]),
                    ]
                elif case == "br_hidden":
                    popup_play(pop, sw, cdp, doc)
                    wait(speaking, pop)
                    wait(lambda: any("Opening hours" in h[1] for h in doc.evaluate("trace")), pop)
                    doc.wait_for_timeout(300)
                    snap = snapshot()
                    print(" ", case, json.dumps({k: v for k, v in snap.items() if k != "spoken_all"},
                                                ensure_ascii=False)[:700])
                    checks = [
                        ("page Play starts at the article start",
                         snap["spoken"][0].startswith("The notice is posted on the gate")),
                        ("the sentence after the <br> highlights on its own words",
                         any(h[1].startswith("Opening hours are nine until five") for h in doc.evaluate("trace"))),
                        ("the hidden sentence is never spoken",
                         "nothing at all" not in snap["spoken_all"]),
                        ("the hidden sentence never highlights",
                         not any("nothing at all" in h[1] for h in doc.evaluate("trace"))),
                    ]
                elif case == "vis_ib":
                    popup_play(pop, sw, cdp, doc)
                    wait(speaking, pop)
                    wait(lambda: any("Locals spell" in h[1] for h in doc.evaluate("trace")), pop)
                    doc.wait_for_timeout(300)
                    snap = snapshot()
                    print(" ", case, json.dumps({k: v for k, v in snap.items() if k != "spoken_all"},
                                                ensure_ascii=False)[:700])
                    heads = snap["span_heads"]
                    checks = [
                        ("page Play starts at the article start",
                         snap["spoken"][0].startswith("Locals spell the warden's shortcut word")),
                        ("the hidden sentence is never spoken",
                         "gate ledger" not in snap["spoken_all"]),
                        ("the hidden sentence never highlights",
                         not any("gate ledger" in h[1] for h in doc.evaluate("trace"))),
                        ("the glued word is read inside its own sentence",
                         any("word abc, and it opens" in s for s in snap["spoken_all"].split(" | "))),
                        ("the glued word highlights as one word on its own characters",
                         any(h.split(":", 1)[1] == "abc" for h in heads)
                         and not any(h.split(":", 1)[1] in ("a", "b", "c") for h in heads)),
                    ]
                for name, ok in checks:
                    print("  ", "PASS" if ok else "FAIL", case, "-", name)
                return all(ok for _, ok in checks)
            finally:
                c.close()

    with tempfile.TemporaryDirectory() as www:
        pathlib.Path(www, "verse.html").write_text(HTML)
        # Fixture pages served under short names (br-hidden.html, vis-ib.html).
        fixtures_dir = pathlib.Path(__file__).resolve().parent / "fixtures"
        for required, served_name in (("br-hidden-highlight.html", "br-hidden.html"),
                                      ("vis-ib-hidden.html", "vis-ib.html")):
            source = fixtures_dir / required
            if source.exists():
                pathlib.Path(www, served_name).write_text(source.read_text())
            elif served_name.replace(".html", "") in {c.replace("_", "-") for c in cases}:
                raise SystemExit("scripts/fixtures/" + required + " is missing")
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 8895), functools.partial(Quiet, directory=www))
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        base = "http://127.0.0.1:" + str(httpd.server_port)
        failed = []
        for case in cases:
            try:
                ok = scenario(case)
            except Exception:  # noqa: BLE001
                traceback.print_exc()
                ok = False
            if not ok:
                failed.append(case)
        httpd.shutdown()
        print("RESULT", "PASS" if not failed else "FAIL", "cases:", cases, "failed:", failed, "| build:", root)
        return 0 if not failed else 1


if __name__ == "__main__":
    with sync_playwright() as p:
        sys.exit(main(sys.argv[1:]))
