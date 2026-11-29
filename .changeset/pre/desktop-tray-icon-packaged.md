---
"@capybara-hq/desktop": patch
---

The packaged app ships the tray, window and Dock images it loads at run time: 0.1.0-rc.0 left them out
of the bundle, so the macOS menu bar showed the name "Capybara" instead of the tray icon.
