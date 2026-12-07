import AppKit

// The driver targets this process and window only. Persist text changes for an
// independent check that real events reached the text view.
final class Fixture: NSObject, NSApplicationDelegate, NSTextViewDelegate {
    let directory = URL(fileURLWithPath: CommandLine.arguments[1])
    let window = NSWindow(contentRect: NSMakeRect(200, 200, 420, 220),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let entry = NSTextView()

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.title = "Pi Studio native control test"
        window.contentView = entry
        entry.delegate = self
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(entry)
        NSApp.activate(ignoringOtherApps: true)
        let target = ["pid": Int(ProcessInfo.processInfo.processIdentifier), "window_id": window.windowNumber]
        do {
            try JSONSerialization.data(withJSONObject: target).write(to: directory.appendingPathComponent("window.json"), options: .atomic)
        } catch { exit(1) }
    }

    func textDidChange(_ notification: Notification) {
        do { try entry.string.write(to: directory.appendingPathComponent("text"), atomically: true, encoding: .utf8) }
        catch { exit(1) }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let fixture = Fixture()
app.delegate = fixture
app.run()
