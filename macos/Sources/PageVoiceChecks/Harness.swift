import Foundation

final class Harness {
    private(set) var passed = 0
    private(set) var failures: [String] = []
    private var current = ""

    func check(_ name: String, _ body: () throws -> Void) {
        current = name
        let before = failures.count
        do { try body() } catch { failures.append("\(name): threw \(error)") }
        if failures.count == before { passed += 1; print("  ✓ \(name)") } else { print("  ✗ \(name)") }
    }

    @MainActor
    func check(_ name: String, _ body: () async throws -> Void) async {
        current = name
        let before = failures.count
        do { try await body() } catch { failures.append("\(name): threw \(error)") }
        if failures.count == before { passed += 1; print("  ✓ \(name)") } else { print("  ✗ \(name)") }
    }

    func expect(_ condition: Bool, _ message: @autoclosure () -> String = "", file: StaticString = #fileID, line: UInt = #line) {
        if !condition { failures.append("\(current): \(message()) [\(file):\(line)]") }
    }

    func expectEqual<T: Equatable>(_ actual: T, _ expected: T, _ message: @autoclosure () -> String = "", file: StaticString = #fileID, line: UInt = #line) {
        if actual != expected {
            failures.append("\(current): expected \(expected), got \(actual) \(message()) [\(file):\(line)]")
        }
    }

    func finish() -> Never {
        print("\n\(passed) checks passed, \(failures.count) failed")
        for failure in failures { print("FAIL \(failure)") }
        exit(failures.isEmpty ? 0 : 1)
    }
}
