pub(crate) const INDEX: &str = include_str!("../../frontend/index.html");

pub(crate) struct StaticAsset {
    pub content_type: &'static str,
    pub body: &'static [u8],
}

pub(crate) fn get(path: &str) -> Option<StaticAsset> {
    match path {
        "pages/(task-workspace)/settings/devices/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/devices/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/devices/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/devices/page.css.js"
        )))),
        "pages/(task-workspace)/settings/devices/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/devices/page.js"
        )))),
        "api/devices.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/devices.js"
        )))),
        "device-session.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/device-session.js"
        )))),
        "api/browser-use.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/browser-use.js"
        )))),
        "pages/(task-workspace)/settings/browser-use/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/browser-use/page.js"
        )))),
        "pages/(task-workspace)/settings/browser-use/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/browser-use/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/browser-use/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/browser-use/page.css.js"
            ))))
        }
        "pages/(task-workspace)/components/browser-view.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/browser-view.js"
        )))),
        "pages/(task-workspace)/components/browser-view.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/browser-view.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/browser-view.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/browser-view.css.js"
        )))),
        "pages/(task-workspace)/components/browser-view/components/password-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/browser-view/components/password-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/browser-view/components/password-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/browser-view/components/password-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/browser-view/components/password-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/browser-view/components/password-dialog.css.js"
            ))))
        }
        "manifest.webmanifest" => Some(manifest(include_str!(
            "../../frontend/manifest.webmanifest"
        ))),
        "service-worker.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/service-worker.js"
        )))),
        "build-info.js" => Some(js_bytes(include_bytes!(concat!(
            env!("OUT_DIR"),
            "/build-info.js"
        )))),
        "styles.css" => Some(css(include_str!("../../frontend/styles.css"))),
        "host-locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/host-locale.js"
        )))),
        "localization.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/localization.js"
        )))),
        "pages/(task-workspace)/notes/components/info.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info.locale.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/info/components/copy-markdown.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info/components/copy-markdown.locale.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/info/components/copy-path.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info/components/copy-path.locale.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/info/components/download.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info/components/download.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/display-language/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/display-language/page.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/display-language/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/display-language/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/display-language/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/display-language/page.js"
            ))))
        }
        "pages/(task-workspace)/settings/sections.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/sections.locale.js"
        )))),
        "pages/(task-workspace)/settings/sections.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/sections.js"
        )))),
        "pages/(task-workspace)/settings/components/navigator.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/navigator.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/navigator/components/item.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/navigator/components/item.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/layout.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/layout.locale.js"
        )))),
        "action-hint-scope.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/action-hint-scope.locale.js"
        )))),
        "action-hints/components/dialog.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/action-hints/components/dialog.locale.js"
        )))),
        "api/request.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/request.locale.js"
        )))),
        "api/response-error.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/response-error.locale.js"
        )))),
        "api/task-detail.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/task-detail.locale.js"
        )))),
        "chunked-fetch/transfer.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/chunked-fetch/transfer.locale.js"
        )))),
        "components/copy-value.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/copy-value.locale.js"
        )))),
        "components/docx-viewer.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/docx-viewer.locale.js"
        )))),
        "components/docx-viewer/components/document.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/docx-viewer/components/document.locale.js"
        )))),
        "components/file-navigator.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-navigator.locale.js"
        )))),
        "components/file-list.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-list.locale.js"
        )))),
        "components/file-tree.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-tree.locale.js"
        )))),
        "components/file-viewer-presentation.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer-presentation.locale.js"
        )))),
        "components/file-viewer.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer.locale.js"
        )))),
        "components/file-viewer/code-names.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/code-names.locale.js"
        )))),
        "components/file-viewer/components/audio-viewer.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/audio-viewer.locale.js"
            ))))
        }
        "components/file-viewer/components/code-name-menu.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/code-name-menu.locale.js"
            ))))
        }
        "components/file-viewer/components/code-viewer.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/code-viewer.locale.js"
            ))))
        }
        "components/file-viewer/components/details.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/details.locale.js"
        )))),
        "components/file-viewer/components/diff-viewer.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/diff-viewer.locale.js"
            ))))
        }
        "components/file-viewer/components/video-viewer.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/video-viewer.locale.js"
            ))))
        }
        "components/file-viewer/components/visual-diff.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/visual-diff.locale.js"
            ))))
        }
        "components/file-viewer/components/zoom-control.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/zoom-control.locale.js"
            ))))
        }
        "components/git-compare-browser.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/git-compare-browser.locale.js"
        )))),
        "components/git-compare-tree.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/git-compare-tree.locale.js"
        )))),
        "components/hwp-viewer.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/hwp-viewer.locale.js"
        )))),
        "components/icons.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/icons.locale.js"
        )))),
        "components/markdown-preview.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/markdown-preview.locale.js"
        )))),
        "components/pagination.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pagination.locale.js"
        )))),
        "components/pagination/components/button.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pagination/components/button.locale.js"
        )))),
        "components/pane-resizer.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pane-resizer.locale.js"
        )))),
        "components/pdf-viewer.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pdf-viewer.locale.js"
        )))),
        "components/pptx-viewer.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pptx-viewer.locale.js"
        )))),
        "components/pptx-viewer/components/document.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pptx-viewer/components/document.locale.js"
        )))),
        "components/segmented-control.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/segmented-control.locale.js"
        )))),
        "components/split-view.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/split-view.locale.js"
        )))),
        "components/terminal-view.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/terminal-view.locale.js"
        )))),
        "components/xlsx-viewer.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/xlsx-viewer.locale.js"
        )))),
        "components/xlsx-viewer/components/sheet-tabs.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/xlsx-viewer/components/sheet-tabs.locale.js"
            ))))
        }
        "file-status.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/file-status.locale.js"
        )))),
        "fonts.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/fonts.locale.js"
        )))),
        "keyboard-navigation.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation.locale.js"
        )))),
        "keyboard-navigation/components/hud.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/hud.locale.js"
        )))),
        "keyboard-navigation/components/selector.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/selector.locale.js"
        )))),
        "keyboard-navigation/components/shortcut-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/keyboard-navigation/components/shortcut-dialog.locale.js"
            ))))
        }
        "keyboard-navigation/components/shortcut-list.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/keyboard-navigation/components/shortcut-list.locale.js"
            ))))
        }
        "keyboard-navigation/shortcuts.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/shortcuts.locale.js"
        )))),
        "pages/(task-workspace)/codex-status/components/reset-credit-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/components/reset-credit-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/components/runtime-restart-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/components/runtime-restart-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/components/runtime-update-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/components/runtime-update-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/model.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/codex-status/model.locale.js"
        )))),
        "pages/(task-workspace)/codex-status/runtime-restart-lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/runtime-restart-lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/runtime-update-lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/runtime-update-lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/conversation-switcher-button.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/conversation-switcher-button.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/conversation-switcher-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/conversation-switcher-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/language-server-install-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/language-server-install-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/navigation.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/navigation.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/update-task-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/update-task-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/layout.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/layout.locale.js"
        )))),
        "pages/(task-workspace)/live-updates.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/live-updates.locale.js"
        )))),
        "pages/(task-workspace)/notes/components/document.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/document.locale.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/navigator.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/navigator.locale.js"
            ))))
        }
        "pages/(task-workspace)/notes/layout.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/layout.locale.js"
        )))),
        "pages/(task-workspace)/notes/tree.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/tree.locale.js"
        )))),
        "pages/(task-workspace)/settings/about/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/about/page.locale.js"
        )))),
        "pages/(task-workspace)/settings/antigravity/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/antigravity/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/goose/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/goose/page.locale.js"
        )))),
        "pages/(task-workspace)/settings/goose/components/model-tree.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/goose/components/model-tree.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/appearance/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/appearance/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/claude/display.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/claude/display.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/claude/components/update-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/claude/components/update-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/claude/lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/claude/lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/claude/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/claude/page.locale.js"
        )))),
        "pages/(task-workspace)/settings/codex/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/codex/page.locale.js"
        )))),
        "pages/(task-workspace)/settings/components/provider-list.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/provider-list.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/provider-list/components/key-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/provider-list/components/key-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/refresh-button.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/refresh-button.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/runtime.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/runtime.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/copilot/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/copilot/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/muse/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/muse/page.locale.js"
        )))),
        "pages/(task-workspace)/settings/copilot/usage.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/copilot/usage.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/decision-model/lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/decision-model/lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/decision-model/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/decision-model/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/files/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/files/page.locale.js"
        )))),
        "pages/(task-workspace)/settings/fonts/lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/fonts/lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/fonts/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/fonts/page.locale.js"
        )))),
        "pages/(task-workspace)/settings/grok/display.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/grok/display.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/grok/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/grok/page.locale.js"
        )))),
        "pages/(task-workspace)/settings/keyboard/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/keyboard/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/language-servers/lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/language-servers/lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/language-servers/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/language-servers/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/name-and-icon/lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/name-and-icon/lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/name-and-icon/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/name-and-icon/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/notifications/lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/notifications/lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/notifications/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/notifications/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/remote-access/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/remote-access/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/previews/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/previews/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/previews/components/proxy-port.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/previews/components/proxy-port.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/remote-access/tailscale.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/remote-access/tailscale.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/voice/lifecycle.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/voice/lifecycle.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/voice/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/voice/page.locale.js"
        )))),
        "pages/(task-workspace)/task-store-status/model.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/task-store-status/model.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/layout.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/layout.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/state.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/state.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/places.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/places.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file/content.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file/content.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/layout.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/layout.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/layout.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/layout.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/active-turn.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/active-turn.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command/model.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command/model.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group/model.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group/model.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call/model.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call/model.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/entries.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/entries.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/event-rows.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/event-rows.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/turn-rows.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/turn-rows.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/model.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/model.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions/language-servers.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions/language-servers.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/layout.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/layout.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/history.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/history.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload/paths.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload/paths.locale.js"
            ))))
        }
        "pages/(task-workspace)/conversation-session.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/conversation-session.locale.js"
        )))),
        "pages/(task-workspace)/components/(conversation)/floating-conversation.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/floating-conversation.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/components/git-menu.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/components/git-menu.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/components/header.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/components/header.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/components/terminal-button.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/components/terminal-button.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/layout.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/layout.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list/components/section.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list/components/section.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.locale.js"
            ))))
        }
        "pages/(task-workspace)/unseen-complete.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/unseen-complete.locale.js"
        )))),
        "pages/(task-workspace)/tasks/components/archived-delete-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/archived-delete-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/archived-task-list.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/archived-task-list.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/attachments.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/attachments.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/command-menu.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/command-menu.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/context-usage.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/context-usage.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/voice-input.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/voice-input.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/voice-recorder.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/voice-recorder.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/directory-field.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/directory-field.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/directory-field/control.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/directory-field/control.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/directory-path.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/directory-path.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/image-preview-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/image-preview-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/navigator.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/navigator.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/task-absence.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/task-absence.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/task-create.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/task-create.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/task-store-recovery.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/task-store-recovery.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/picker-popover.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/picker-popover.locale.js"
            ))))
        }
        "pages/(task-workspace)/tasks/layout.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/layout.locale.js"
        )))),
        "pages/(task-workspace)/tasks/new/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/new/page.locale.js"
        )))),
        "pages/(task-workspace)/tasks/recovery/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/recovery/page.locale.js"
        )))),
        "pages/(task-workspace)/runtime-state.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/runtime-state.locale.js"
        )))),
        "pages/(task-workspace)/tasks/stream.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/stream.locale.js"
        )))),
        "pages/(task-workspace)/task-events.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/task-events.locale.js"
        )))),
        "pages/(task-workspace)/task-format.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/task-format.locale.js"
        )))),
        "pages/(task-workspace)/tasks/task-list-model.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/task-list-model.locale.js"
            ))))
        }
        "pages/components/build-mismatch-alert.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/components/build-mismatch-alert.locale.js"
        )))),
        "pages/components/update-dialog.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/components/update-dialog.locale.js"
        )))),
        "pages/components/update-result-dialog.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/components/update-result-dialog.locale.js"
        )))),
        "pages/layout.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/layout.locale.js"
        )))),
        "settings.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/settings.locale.js"
        )))),
        "theme.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/theme.locale.js"
        )))),
        "watch.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/watch.locale.js"
        )))),
        "components/dom.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/dom.locale.js"
        )))),
        "app.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/app.js"
        )))),
        "lit/index.js" => Some(js(include_str!("../../frontend/node_modules/lit/index.js"))),
        "lit/async-directive.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit/async-directive.js"
        ))),
        "lit/decorators.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit/decorators.js"
        ))),
        "lit/directives/keyed.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit/directives/keyed.js"
        ))),
        "lit/directives/live.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit/directives/live.js"
        ))),
        "lit/directives/repeat.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit/directives/repeat.js"
        ))),
        "lit/directives/unsafe-html.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit/directives/unsafe-html.js"
        ))),
        "lit-html/lit-html.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-html/lit-html.js"
        ))),
        "lit-html/async-directive.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-html/async-directive.js"
        ))),
        "lit-html/directive.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-html/directive.js"
        ))),
        "lit-html/directive-helpers.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-html/directive-helpers.js"
        ))),
        "lit-html/directives/keyed.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-html/directives/keyed.js"
        ))),
        "lit-html/directives/live.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-html/directives/live.js"
        ))),
        "lit-html/directives/repeat.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-html/directives/repeat.js"
        ))),
        "lit-html/directives/unsafe-html.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-html/directives/unsafe-html.js"
        ))),
        "lit-html/is-server.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-html/is-server.js"
        ))),
        "lit-element/lit-element.js" => Some(js(include_str!(
            "../../frontend/node_modules/lit-element/lit-element.js"
        ))),
        "@lit/reactive-element/reactive-element.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/reactive-element.js"
        ))),
        "@lit/reactive-element/css-tag.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/css-tag.js"
        ))),
        "@lit/reactive-element/decorators/base.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/base.js"
        ))),
        "@lit/reactive-element/decorators/custom-element.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/custom-element.js"
        ))),
        "@lit/reactive-element/decorators/event-options.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/event-options.js"
        ))),
        "@lit/reactive-element/decorators/property.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/property.js"
        ))),
        "@lit/reactive-element/decorators/query-all.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/query-all.js"
        ))),
        "@lit/reactive-element/decorators/query-assigned-elements.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/query-assigned-elements.js"
        ))),
        "@lit/reactive-element/decorators/query-assigned-nodes.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/query-assigned-nodes.js"
        ))),
        "@lit/reactive-element/decorators/query-async.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/query-async.js"
        ))),
        "@lit/reactive-element/decorators/query.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/query.js"
        ))),
        "@lit/reactive-element/decorators/state.js" => Some(js(include_str!(
            "../../frontend/node_modules/@lit/reactive-element/decorators/state.js"
        ))),
        "tslib/tslib.es6.mjs" => Some(js(include_str!(
            "../../frontend/node_modules/tslib/tslib.es6.mjs"
        ))),
        "api.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api.js"
        )))),
        "api/agents.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/agents.js"
        )))),
        "api/decision-model.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/decision-model.js"
        )))),
        "api/files.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/files.js"
        )))),
        "api/fonts.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/fonts.js"
        )))),
        "api/git.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/git.js"
        )))),
        "api/github.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/github.js"
        )))),
        "api/language-servers.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/language-servers.js"
        )))),
        "api/live.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/live.js"
        )))),
        "api/notes.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/notes.js"
        )))),
        "api/push.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/push.js"
        )))),
        "api/request.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/request.js"
        )))),
        "api/response-error.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/response-error.js"
        )))),
        "api/server.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/server.js"
        )))),
        "api/task-detail.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/task-detail.js"
        )))),
        "api/previews.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/previews.js"
        )))),
        "api/bots.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/bots.js"
        )))),
        "api/tasks.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/tasks.js"
        )))),
        "api/terminal.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/terminal.js"
        )))),
        "api/voice.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/api/voice.js"
        )))),
        "action-hint-scope.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/action-hint-scope.js"
        )))),
        "element-declarations.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/element-declarations.js"
        )))),
        "shadow-roots.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/shadow-roots.js"
        )))),
        "server-identity.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/server-identity.js"
        )))),
        "popover-focus.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/popover-focus.js"
        )))),
        "caffold-element.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/caffold-element.js"
        )))),
        "caffold-element/base.css" => {
            Some(css(include_str!("../../frontend/caffold-element/base.css")))
        }
        "caffold-element/base.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/caffold-element/base.css.js"
        )))),
        "markdown-images.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/markdown-images.js"
        )))),
        "markdown-images.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/markdown-images.locale.js"
        )))),
        "component-styles/markdown-image-reserved.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/component-styles/markdown-image-reserved.css.js"
        )))),
        "scoped-style.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/scoped-style.js"
        )))),
        "component-styles/button.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/component-styles/button.css.js"
        )))),
        "component-styles/compact-icon-button.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/component-styles/compact-icon-button.css.js"
        )))),
        "component-styles/switch.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/component-styles/switch.css.js"
        )))),
        "component-styles/details-popover.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/component-styles/details-popover.css.js"
        )))),
        "origin-reachability.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/origin-reachability.js"
        )))),
        "file-status.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/file-status.js"
        )))),
        "chunked-fetch.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/chunked-fetch.js"
        )))),
        "chunked-fetch/cell-scheduler.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/chunked-fetch/cell-scheduler.js"
        )))),
        "chunked-fetch/in-flight-limit.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/chunked-fetch/in-flight-limit.js"
        )))),
        "chunked-fetch/transfer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/chunked-fetch/transfer.js"
        )))),
        "fonts.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/fonts.js"
        )))),
        "navigation-routes.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/navigation-routes.js"
        )))),
        "settings.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/settings.js"
        )))),
        "theme.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/theme.js"
        )))),
        "fonts/GeistSans-Variable.woff2" => Some(woff2(include_bytes!(
            "../../frontend/assets/fonts/GeistSans-Variable.woff2"
        ))),
        "fonts/GeistSans-OFL.txt" => Some(plain_text(include_str!(
            "../../frontend/assets/fonts/GeistSans-OFL.txt"
        ))),
        "fonts/GeistMonoNerdFontMono-Regular.woff2" => Some(woff2(include_bytes!(
            "../../frontend/assets/fonts/GeistMonoNerdFontMono-Regular.woff2"
        ))),
        "fonts/GeistMonoNerdFontMono-Bold.woff2" => Some(woff2(include_bytes!(
            "../../frontend/assets/fonts/GeistMonoNerdFontMono-Bold.woff2"
        ))),
        "fonts/GeistMonoNerdFont-OFL.txt" => Some(plain_text(include_str!(
            "../../frontend/assets/fonts/GeistMonoNerdFont-OFL.txt"
        ))),
        "icons/caffold.png" => Some(png(include_bytes!(
            "../../frontend/assets/icons/caffold.png"
        ))),
        "icons/favicon-32.png" => Some(png(include_bytes!(
            "../../frontend/assets/icons/favicon-32.png"
        ))),
        "icons/icon-192.png" => Some(png(include_bytes!(
            "../../frontend/assets/icons/icon-192.png"
        ))),
        "icons/icon-512.png" => Some(png(include_bytes!(
            "../../frontend/assets/icons/icon-512.png"
        ))),
        "icons/maskable-192.png" => Some(png(include_bytes!(
            "../../frontend/assets/icons/maskable-192.png"
        ))),
        "icons/maskable-512.png" => Some(png(include_bytes!(
            "../../frontend/assets/icons/maskable-512.png"
        ))),
        "icons/apple-touch-icon.png" => Some(png(include_bytes!(
            "../../frontend/assets/icons/apple-touch-icon.png"
        ))),
        "brand/git-logomark-light.svg" => Some(svg(include_str!(
            "../../frontend/assets/brand/git-logomark-light.svg"
        ))),
        "brand/git-logomark-dark.svg" => Some(svg(include_str!(
            "../../frontend/assets/brand/git-logomark-dark.svg"
        ))),
        "brand/github-invertocat-light.svg" => Some(svg(include_str!(
            "../../frontend/assets/brand/github-invertocat-light.svg"
        ))),
        "brand/github-invertocat-dark.svg" => Some(svg(include_str!(
            "../../frontend/assets/brand/github-invertocat-dark.svg"
        ))),
        "brand/codex-template.png" => Some(png(include_bytes!(
            "../../frontend/assets/brand/codex-template.png"
        ))),
        "brand/codex-template@2x.png" => Some(png(include_bytes!(
            "../../frontend/assets/brand/codex-template@2x.png"
        ))),
        "brand/claude-template.png" => Some(png(include_bytes!(
            "../../frontend/assets/brand/claude-template.png"
        ))),
        "brand/antigravity-icon.svg" => Some(svg(include_str!(
            "../../frontend/assets/brand/antigravity-icon.svg"
        ))),
        "brand/copilot.svg" => Some(svg(include_str!("../../frontend/assets/brand/copilot.svg"))),
        "brand/muse.svg" => Some(svg(include_str!("../../frontend/assets/brand/muse.svg"))),
        "brand/grok-template.png" => Some(png(include_bytes!(
            "../../frontend/assets/brand/grok-template.png"
        ))),
        "pages/layout.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/layout.css.js"
        )))),
        "pages/component-styles/busy-spin.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/component-styles/busy-spin.css.js"
        )))),
        "pages/(task-workspace)/component-styles/file-list-heading.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/component-styles/file-list-heading.css.js"
            ))))
        }
        "pages/(task-workspace)/component-styles/file-header.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/component-styles/file-header.css.js"
            ))))
        }
        "pages/layout.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/layout.js"
        )))),
        "pages/navigation-history.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/navigation-history.js"
        )))),
        "pages/navigation-history/machine.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/navigation-history/machine.js"
        )))),
        "pages/navigation-history/policy.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/navigation-history/policy.js"
        )))),
        "pages/foreground-recovery.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/foreground-recovery.js"
        )))),
        "pages/foreground-recovery/browser-signals.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/foreground-recovery/browser-signals.js"
        )))),
        "pages/foreground-recovery/lifecycle.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/foreground-recovery/lifecycle.js"
        )))),
        "pages/foreground-recovery/machine.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/foreground-recovery/machine.js"
        )))),
        "pages/foreground-recovery/diagnostics.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/foreground-recovery/diagnostics.js"
        )))),
        "pages/pwa-update-feedback.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/pwa-update-feedback.js"
        )))),
        "pages/pwa-update-feedback.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/pwa-update-feedback.locale.js"
        )))),
        "pages/pwa-update-lifecycle.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/pwa-update-lifecycle.js"
        )))),
        "pages/pwa-update-lifecycle/diagnostics.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/pwa-update-lifecycle/diagnostics.js"
        )))),
        "pages/pwa-update-lifecycle/machine.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/pwa-update-lifecycle/machine.js"
        )))),
        "pages/pwa-update-lifecycle/runtime.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/pwa-update-lifecycle/runtime.js"
        )))),
        "pages/components/build-mismatch-alert.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/components/build-mismatch-alert.css.js"
        )))),
        "pages/components/build-mismatch-alert.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/components/build-mismatch-alert.js"
        )))),
        "pages/components/update-dialog.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/components/update-dialog.css.js"
        )))),
        "pages/components/update-dialog.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/components/update-dialog.js"
        )))),
        "pages/components/update-result-dialog.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/components/update-result-dialog.css.js"
        )))),
        "pages/components/update-result-dialog.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/components/update-result-dialog.js"
        )))),
        "components/file-tree.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-tree.css.js"
        )))),
        "components/file-tree.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-tree.js"
        )))),
        "components/file-navigator.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-navigator.css.js"
        )))),
        "components/file-navigator.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-navigator.js"
        )))),
        "components/file-list.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-list.css.js"
        )))),
        "components/file-list.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-list.js"
        )))),
        "components/pane-resizer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pane-resizer.css.js"
        )))),
        "components/pane-resizer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pane-resizer.js"
        )))),
        "components/split-view.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/split-view.css.js"
        )))),
        "components/split-view.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/split-view.js"
        )))),
        "watch.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/watch.js"
        )))),
        "pages/(task-workspace)/settings/appearance/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/appearance/page.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/appearance/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/appearance/page.js"
        )))),
        "pages/(task-workspace)/settings/fonts/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/fonts/page.css.js"
        )))),
        "pages/(task-workspace)/settings/fonts/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/fonts/page.js"
        )))),
        "pages/(task-workspace)/settings/fonts/lifecycle.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/fonts/lifecycle.js"
        )))),
        "pages/(task-workspace)/settings/keyboard/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/keyboard/page.css.js"
        )))),
        "pages/(task-workspace)/settings/keyboard/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/keyboard/page.js"
        )))),
        "pages/(task-workspace)/settings/files/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/files/page.css.js"
        )))),
        "pages/(task-workspace)/settings/files/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/files/page.js"
        )))),
        "pages/(task-workspace)/settings/language-servers/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/language-servers/page.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/language-servers/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/language-servers/page.js"
            ))))
        }
        "pages/(task-workspace)/settings/language-servers/lifecycle.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/language-servers/lifecycle.js"
            ))))
        }
        "pages/(task-workspace)/settings/notifications/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/notifications/page.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/notifications/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/notifications/page.js"
        )))),
        "pages/(task-workspace)/settings/notifications/lifecycle.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/notifications/lifecycle.js"
            ))))
        }
        "pages/(task-workspace)/settings/name-and-icon/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/name-and-icon/page.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/name-and-icon/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/name-and-icon/page.js"
        )))),
        "pages/(task-workspace)/settings/name-and-icon/lifecycle.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/name-and-icon/lifecycle.js"
            ))))
        }
        "pages/(task-workspace)/settings/remote-access/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/remote-access/page.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/previews/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/previews/page.css.js"
        )))),
        "pages/(task-workspace)/settings/remote-access/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/remote-access/page.js"
        )))),
        "pages/(task-workspace)/settings/previews/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/previews/page.js"
        )))),
        "pages/(task-workspace)/settings/previews/components/proxy-port.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/previews/components/proxy-port.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/previews/components/proxy-port.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/previews/components/proxy-port.js"
            ))))
        }
        "pages/(task-workspace)/settings/remote-access/tailscale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/remote-access/tailscale.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/document.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/document.css.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/document.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/components/document.js"
        )))),
        "pages/(task-workspace)/notes/layout/selection.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/layout/selection.js"
        )))),
        "pages/(task-workspace)/notes/components/info.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/components/info.css.js"
        )))),
        "pages/(task-workspace)/notes/components/info.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/components/info.js"
        )))),
        "pages/(task-workspace)/notes/components/info/components/copy-markdown.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info/components/copy-markdown.css.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/info/components/copy-markdown.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info/components/copy-markdown.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/info/components/copy-path.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info/components/copy-path.css.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/info/components/copy-path.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info/components/copy-path.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/info/components/download.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info/components/download.css.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/info/components/download.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/info/components/download.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/navigator.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/notes/components/navigator.css.js"
            ))))
        }
        "pages/(task-workspace)/notes/components/navigator.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/components/navigator.js"
        )))),
        "pages/(task-workspace)/notes/layout.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/layout.css.js"
        )))),
        "pages/(task-workspace)/notes/layout.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/layout.js"
        )))),
        "pages/(task-workspace)/notes/tree.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/tree.js"
        )))),
        "pages/(task-workspace)/notes/move-into-pane.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/notes/move-into-pane.js"
        )))),
        "pages/(task-workspace)/settings/layout.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/layout.css.js"
        )))),
        "pages/(task-workspace)/settings/layout.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/layout.js"
        )))),
        "pages/(task-workspace)/settings/components/navigator.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/navigator.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/navigator.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/navigator.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/navigator/components/item.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/navigator/components/item.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/navigator/components/item.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/navigator/components/item.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/action-card.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/action-card.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/action-card.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/action-card.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/alert.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/alert.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/alert.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/components/alert.js"
        )))),
        "pages/(task-workspace)/settings/components/note.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/note.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/note.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/components/note.js"
        )))),
        "pages/(task-workspace)/settings/components/detail-list.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/detail-list.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/detail-list.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/detail-list.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/provider-list.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/provider-list.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/provider-list.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/provider-list.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/provider-list/components/key-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/provider-list/components/key-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/provider-list/components/key-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/provider-list/components/key-dialog.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/refresh-button.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/refresh-button.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/refresh-button.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/refresh-button.js"
            ))))
        }
        "pages/(task-workspace)/settings/codex/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/codex/page.css.js"
        )))),
        "pages/(task-workspace)/settings/codex/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/codex/page.js"
        )))),
        "pages/(task-workspace)/settings/claude/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/claude/page.css.js"
        )))),
        "pages/(task-workspace)/settings/claude/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/claude/page.js"
        )))),
        "pages/(task-workspace)/settings/claude/display.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/claude/display.js"
        )))),
        "pages/(task-workspace)/settings/claude/lifecycle.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/claude/lifecycle.js"
        )))),
        "pages/(task-workspace)/settings/claude/components/update-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/claude/components/update-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/claude/components/update-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/claude/components/update-dialog.js"
            ))))
        }
        "pages/(task-workspace)/settings/voice/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/voice/page.css.js"
        )))),
        "pages/(task-workspace)/bots/voice-chat/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/voice-chat/page.css.js"
        )))),
        "pages/(task-workspace)/bots/voice-chat/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/voice-chat/page.locale.js"
        )))),
        "pages/(task-workspace)/bots/voice-chat/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/voice-chat/page.js"
        )))),
        "pages/(task-workspace)/components/voice-chat/components/dial.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/voice-chat/components/dial.css.js"
            ))))
        }
        "pages/(task-workspace)/components/voice-chat/components/dial.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/voice-chat/components/dial.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/voice-chat/components/dial.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/voice-chat/components/dial.js"
            ))))
        }
        "pages/(task-workspace)/components/voice-chat.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/voice-chat.css.js"
        )))),
        "pages/(task-workspace)/components/voice-chat.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/voice-chat.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/voice-chat.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/voice-chat.js"
        )))),
        "pages/(task-workspace)/settings/voice-chat/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/voice-chat/page.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/voice-chat/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/voice-chat/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/settings/voice-chat/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/voice-chat/page.js"
        )))),
        "pages/(task-workspace)/voice-chat/audio.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/voice-chat/audio.js"
        )))),
        "pages/(task-workspace)/voice-chat/audio/live-speaker.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/voice-chat/audio/live-speaker.js"
            ))))
        }
        "pages/(task-workspace)/voice-chat/audio/voice-worklet.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/voice-chat/audio/voice-worklet.js"
            ))))
        }
        "pages/(task-workspace)/voice-chat/audio/picture.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/voice-chat/audio/picture.js"
        )))),
        "pages/(task-workspace)/voice-chat/model.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/voice-chat/model.locale.js"
        )))),
        "pages/(task-workspace)/voice-chat/model.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/voice-chat/model.js"
        )))),
        "pages/(task-workspace)/settings/voice/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/voice/page.js"
        )))),
        "pages/(task-workspace)/settings/voice/lifecycle.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/voice/lifecycle.js"
        )))),
        "pages/(task-workspace)/settings/decision-model/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/decision-model/page.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/decision-model/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/decision-model/page.js"
            ))))
        }
        "pages/(task-workspace)/settings/decision-model/lifecycle.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/decision-model/lifecycle.js"
            ))))
        }
        "pages/(task-workspace)/settings/grok/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/grok/page.css.js"
        )))),
        "pages/(task-workspace)/settings/antigravity/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/antigravity/page.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/goose/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/goose/page.css.js"
        )))),
        "pages/(task-workspace)/settings/goose/components/model-tree.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/goose/components/model-tree.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/copilot/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/copilot/page.css.js"
        )))),
        "pages/(task-workspace)/settings/muse/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/muse/page.css.js"
        )))),
        "pages/(task-workspace)/settings/grok/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/grok/page.js"
        )))),
        "pages/(task-workspace)/settings/antigravity/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/antigravity/page.js"
        )))),
        "pages/(task-workspace)/settings/goose/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/goose/page.js"
        )))),
        "pages/(task-workspace)/settings/goose/components/model-tree.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/goose/components/model-tree.js"
            ))))
        }
        "pages/(task-workspace)/settings/copilot/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/copilot/page.js"
        )))),
        "pages/(task-workspace)/settings/muse/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/muse/page.js"
        )))),
        "pages/(task-workspace)/settings/copilot/usage.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/copilot/usage.js"
        )))),
        "pages/(task-workspace)/settings/grok/display.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/grok/display.js"
        )))),
        "pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/runtime.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/components/runtime.js"
        )))),
        "pages/(task-workspace)/settings/components/runtime.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/runtime.css.js"
            ))))
        }
        "pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.js"
            ))))
        }
        "pages/(task-workspace)/settings/about/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/about/page.css.js"
        )))),
        "pages/(task-workspace)/settings/about/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/settings/about/page.js"
        )))),
        "pages/(task-workspace)/layout.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/layout.css.js"
        )))),
        "pages/(task-workspace)/layout.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/layout.js"
        )))),
        "pages/(task-workspace)/task-create-intent-event.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/task-create-intent-event.js"
        )))),
        "pages/(task-workspace)/language-servers.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/language-servers.js"
        )))),
        "keyboard-navigation.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation.js"
        )))),
        "scroll-scope.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/scroll-scope.js"
        )))),
        "keyboard-navigation/control.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/control.js"
        )))),
        "keyboard-navigation/context.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/context.js"
        )))),
        "keyboard-navigation/model.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/model.js"
        )))),
        "keyboard-navigation/shortcuts.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/shortcuts.js"
        )))),
        "keyboard-navigation/components/hud.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/hud.css.js"
        )))),
        "keyboard-navigation/components/hud.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/hud.js"
        )))),
        "keyboard-navigation/components/selector.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/selector.css.js"
        )))),
        "keyboard-navigation/components/selector.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/selector.js"
        )))),
        "keyboard-navigation/components/presentation.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/presentation.css.js"
        )))),
        "keyboard-navigation/components/presentation.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/presentation.js"
        )))),
        "keyboard-navigation/components/shortcut-list.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/shortcut-list.css.js"
        )))),
        "keyboard-navigation/components/shortcut-list.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/shortcut-list.js"
        )))),
        "keyboard-navigation/components/shortcut-dialog.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/shortcut-dialog.css.js"
        )))),
        "keyboard-navigation/components/shortcut-dialog.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/keyboard-navigation/components/shortcut-dialog.js"
        )))),
        "action-hints.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/action-hints.js"
        )))),
        "action-hints/control.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/action-hints/control.js"
        )))),
        "action-hints/declarations.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/action-hints/declarations.js"
        )))),
        "action-hints/model.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/action-hints/model.js"
        )))),
        "action-hints/components/dialog.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/action-hints/components/dialog.css.js"
        )))),
        "action-hints/components/dialog.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/action-hints/components/dialog.js"
        )))),
        "pages/(task-workspace)/live-updates.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/live-updates.js"
        )))),
        "pages/(task-workspace)/live-updates/lifecycle.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/live-updates/lifecycle.js"
        )))),
        "pages/(task-workspace)/components/navigation.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/navigation.css.js"
        )))),
        "pages/(task-workspace)/bots/components/navigator.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/navigator.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header.locale.js"
            ))))
        }

        "pages/(task-workspace)/bots/(detail)/components/handoff-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/handoff-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/handoff-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/handoff-dialog.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/handoff-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/handoff-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/files/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/files/page.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/files/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/(detail)/files/page.js"
        )))),
        "pages/(task-workspace)/bots/(detail)/files/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/files/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/layout.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/(detail)/layout.css.js"
        )))),
        "pages/(task-workspace)/bots/(detail)/layout.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/(detail)/layout.js"
        )))),
        "pages/(task-workspace)/bots/(detail)/layout.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/(detail)/layout.locale.js"
        )))),
        "pages/(task-workspace)/bots/layout.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/layout.css.js"
        )))),
        "pages/(task-workspace)/bots/layout.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/layout.js"
        )))),
        "pages/(task-workspace)/bots/layout.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/layout.locale.js"
        )))),
        "pages/(task-workspace)/bots/new/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/new/page.css.js"
        )))),
        "pages/(task-workspace)/bots/new/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/new/page.js"
        )))),
        "pages/(task-workspace)/bots/new/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/new/page.locale.js"
        )))),
        "pages/(task-workspace)/components/(conversation)/conversation-pane/state.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/state.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/state.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/state.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/navigator.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/components/navigator.js"
        )))),
        "pages/(task-workspace)/bots/components/navigator/reorder.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/navigator/reorder.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/navigator.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/navigator.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/component-styles/labels.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/component-styles/labels.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/component-styles/list-item-button.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/component-styles/list-item-button.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/graph.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/graph.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/graph.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/graph.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/graph.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/graph.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap/projection.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap/projection.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/list-item.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/list-item.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/list-item.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/list-item.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/task-state.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/task-state.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/task-state.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/task-state.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/task-state.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/task-state.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/tools.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/tools.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/tools.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/tools.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/components/tools.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/components/tools.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/geometry.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/geometry.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/page.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/(detail)/board/page.js"
        )))),
        "pages/(task-workspace)/bots/(detail)/board/page.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/page.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/presentation.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/presentation.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/presentation.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/board/presentation.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/board/routing.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/(detail)/board/routing.js"
        )))),
        "pages/(task-workspace)/bots/components/(schedule)/run-outcome.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/run-outcome.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/run-outcome.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/run-outcome.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/run-outcome.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/run-outcome.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-details.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-details.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-details.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-details.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-details.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-details.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/calendar/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/calendar/page.js"
        )))),
        "pages/(task-workspace)/bots/calendar/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/calendar/page.css.js"
        )))),
        "pages/(task-workspace)/bots/calendar/page.locale.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/calendar/page.locale.js"
        )))),
        "pages/(task-workspace)/bots/calendar/components/bot-filter.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/calendar/components/bot-filter.js"
            ))))
        }
        "pages/(task-workspace)/bots/calendar/components/bot-filter.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/calendar/components/bot-filter.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/calendar/components/bot-filter.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/calendar/components/bot-filter.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/month.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/month.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/month-read.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/month-read.js"
            ))))
        }
        "pages/(task-workspace)/bots/calendar/bot-choice.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/calendar/bot-choice.js"
        )))),
        "pages/(task-workspace)/bots/schedule-conditions.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/schedule-conditions.js"
        )))),
        "pages/(task-workspace)/bots/schedule-read.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/schedule-read.js"
        )))),
        "pages/(task-workspace)/bots/schedule-days.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/bots/schedule-days.js"
        )))),
        "pages/(task-workspace)/bots/components/(schedule)/schedule-items.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-items.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-items.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-items.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-items.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-items.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/components/(schedule)/schedule-items/open-item.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/components/(schedule)/schedule-items/open-item.js"
            ))))
        }
        "pages/(task-workspace)/bots/schedule-conditions.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/schedule-conditions.locale.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation/history.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation/history.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.css.js"
            ))))
        }
        "pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/navigation.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/navigation.js"
        )))),
        "pages/(task-workspace)/components/server-mark.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/server-mark.css.js"
        )))),
        "pages/(task-workspace)/components/server-mark.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/server-mark.js"
        )))),
        "pages/(task-workspace)/components/update-task-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/update-task-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/update-task-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/update-task-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/conversation-switcher-button.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/conversation-switcher-button.css.js"
            ))))
        }
        "pages/(task-workspace)/components/conversation-switcher-button.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/conversation-switcher-button.js"
            ))))
        }
        "pages/(task-workspace)/components/conversation-switcher-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/conversation-switcher-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/conversation-switcher-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/conversation-switcher-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/language-server-install-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/language-server-install-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/language-server-install-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/language-server-install-dialog.js"
            ))))
        }
        "pages/(task-workspace)/codex-status.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/codex-status.js"
        )))),
        "pages/(task-workspace)/codex-status/model.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/codex-status/model.js"
        )))),
        "pages/(task-workspace)/codex-status/lifecycle.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/codex-status/lifecycle.js"
        )))),
        "pages/(task-workspace)/task-store-status.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/task-store-status.js"
        )))),
        "pages/(task-workspace)/task-store-status/model.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/task-store-status/model.js"
        )))),
        "pages/(task-workspace)/task-store-status/lifecycle.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/task-store-status/lifecycle.js"
        )))),
        "pages/(task-workspace)/codex-status/runtime-restart-lifecycle.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/runtime-restart-lifecycle.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/components/runtime-restart-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/components/runtime-restart-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/components/runtime-restart-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/components/runtime-restart-dialog.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/components/reset-credit-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/components/reset-credit-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/components/reset-credit-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/components/reset-credit-dialog.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/runtime-update-lifecycle.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/runtime-update-lifecycle.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/components/runtime-update-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/components/runtime-update-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/codex-status/components/runtime-update-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/codex-status/components/runtime-update-dialog.js"
            ))))
        }
        "pages/(task-workspace)/tasks/layout.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/layout.css.js"
        )))),
        "pages/(task-workspace)/tasks/layout.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/layout.js"
        )))),
        "pages/(task-workspace)/open-settings-event.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/open-settings-event.js"
        )))),
        "pages/(task-workspace)/tasks/task-navigator-intent-event.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/task-navigator-intent-event.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/layout.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/(detail)/layout.css.js"
        )))),
        "pages/(task-workspace)/tasks/(detail)/layout.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/(detail)/layout.js"
        )))),
        "pages/(task-workspace)/tasks/(detail)/layout/repository-surfaces.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/layout/repository-surfaces.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/layout/review-cache.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/layout/review-cache.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/layout/routes.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/layout/routes.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/layout/subject.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/layout/subject.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/layout/terminal-navigation.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/layout/terminal-navigation.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/task-detail-intent-event.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/task-detail-intent-event.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/task-detail-transport-change-event.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/task-detail-transport-change-event.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/layout.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/layout.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/layout.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/layout.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery/control.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery/control.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/summary.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/summary.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(section)/components/summary.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(section)/components/summary.js"
            ))))
        }
        "pages/(task-workspace)/list-fold.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/list-fold.js"
        )))),
        "pages/(task-workspace)/list-reorder.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/list-reorder.js"
        )))),
        "pages/(task-workspace)/runtime-state.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/runtime-state.js"
        )))),
        "pages/(task-workspace)/task-identity.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/task-identity.js"
        )))),
        "pages/(task-workspace)/tasks/stream.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/stream.js"
        )))),
        "pages/(task-workspace)/tasks/stream/machine.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/stream/machine.js"
        )))),
        "pages/(task-workspace)/task-events.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/task-events.js"
        )))),
        "pages/(task-workspace)/task-format.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/task-format.js"
        )))),
        "pages/(task-workspace)/tasks/task-list-model.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/task-list-model.js"
        )))),
        "pages/(task-workspace)/components/(conversation)/composer.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/attachments.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/attachments.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/attachments.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/attachments.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/command-hint.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/command-hint.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/command-hint.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/command-hint.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/command-menu.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/command-menu.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/command-menu.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/command-menu.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/context-usage.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/context-usage.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/components/context-usage.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/components/context-usage.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/picker-popover.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/picker-popover.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/loading-ring.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/loading-ring.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/option-check.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/option-check.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-button.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-button.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-option.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-option.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-popover.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-popover.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/directory-field.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/directory-field.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/directory-field.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/directory-field.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/directory-field/control.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/directory-field/control.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/directory-path.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/directory-path.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/archived-delete-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/archived-delete-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/archived-delete-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/archived-delete-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/content-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/content-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/preview-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/preview-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/preview-list.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/preview-list.js"
        )))),
        "pages/(task-workspace)/components/(conversation)/preview-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/preview-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/preview-list.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/components/preview-list.css.js"
        )))),
        "pages/(task-workspace)/components/(conversation)/preview-dialog.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/preview-dialog.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/preview-list.locale.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/preview-list.locale.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/content-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/content-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/image-preview-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/image-preview-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/image-preview-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/image-preview-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/voice-level-meter.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/voice-level-meter.css.js"
            ))))
        }
        "pages/(task-workspace)/components/voice-level-meter.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/voice-level-meter.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/voice-input.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/voice-input.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/voice-recorder.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/voice-recorder.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/composer/voice-worklet.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/composer/voice-worklet.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/layout.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/layout.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/layout.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/layout.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/layout/archive.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/layout/archive.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/conversation.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/conversation.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/conversation/projection.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/conversation/projection.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/detail-value.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/detail-value.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/held-turn-choices.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/held-turn-choices.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/history.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/history.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/state.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/state.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload/paths.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload/paths.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/discards.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/discards.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/task-metadata.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/task-metadata.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/turn-interrupt.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/turn-interrupt.js"
            ))))
        }
        "pages/(task-workspace)/conversation-session.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/conversation-session.js"
        )))),
        "pages/(task-workspace)/components/(conversation)/conversation-pane.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/model.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/model.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/floating-conversation.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/floating-conversation.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/floating-conversation.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/floating-conversation.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/components/git-menu.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/components/git-menu.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/components/git-menu.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/components/git-menu.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/components/header.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/components/header.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/components/header.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/components/header.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/components/terminal-button.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/components/terminal-button.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/components/terminal-button.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/components/terminal-button.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/page.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/page.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/page/connection.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/page/connection.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/page/keyboard-inset.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/page/keyboard-inset.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/page/keys.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/page/keys.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/page/model.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/page/model.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions/language-servers.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions/language-servers.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/active-turn.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/active-turn.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command/model.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command/model.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/event-capsule.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/event-capsule.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/event-capsule.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/event-capsule.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call/model.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call/model.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group/model.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group/model.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/runs.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/runs.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block/formatted-json.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block/formatted-json.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/entries.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/entries.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/event-rows.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/event-rows.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/turn-rows.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/turn-rows.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/window.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/window.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/reading-position.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/reading-position.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/layout.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/layout.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/layout.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/layout.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/layout/paths.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/layout/paths.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/layout/route.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/layout/route.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/layout/code-names.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/layout/code-names.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/changes-reading.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/changes-reading.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/representations.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/representations.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file/content.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file/content.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/places.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/places.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/places.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/places.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list/list-read.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list/list-read.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list/move-list-item.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list/move-list-item.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list/reorder.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list/reorder.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list/components/section.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list/components/section.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list/components/section.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list/components/section.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.js"
            ))))
        }
        "pages/(task-workspace)/component-styles/clipped-name.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/component-styles/clipped-name.css.js"
            ))))
        }
        "pages/(task-workspace)/component-styles/unseen-complete.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/component-styles/unseen-complete.css.js"
            ))))
        }
        "pages/(task-workspace)/unseen-complete.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/unseen-complete.js"
        )))),
        "pages/(task-workspace)/tasks/components/archived-task-list.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/archived-task-list.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/archived-task-list.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/archived-task-list.js"
            ))))
        }
        "pages/(task-workspace)/tasks/recovery/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/recovery/page.css.js"
        )))),
        "pages/(task-workspace)/tasks/recovery/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/recovery/page.js"
        )))),
        "pages/(task-workspace)/tasks/components/task-store-recovery.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/task-store-recovery.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/task-store-recovery.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/task-store-recovery.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/task-absence.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/task-absence.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/task-absence.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/task-absence.js"
            ))))
        }
        "component-styles/action-icon.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/component-styles/action-icon.css.js"
        )))),
        "pages/(task-workspace)/tasks/components/navigator.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/navigator.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/navigator.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/components/navigator.js"
        )))),
        "pages/(task-workspace)/tasks/components/task-create.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/task-create.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/components/task-create.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/components/task-create.js"
            ))))
        }
        "pages/(task-workspace)/tasks/new/page.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/new/page.css.js"
        )))),
        "pages/(task-workspace)/tasks/new/page.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/new/page.js"
        )))),
        "pages/(task-workspace)/components/(conversation)/conversation-status-chip.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-status-chip.css.js"
            ))))
        }
        "pages/(task-workspace)/components/(conversation)/conversation-status-chip.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/layout.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/layout.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/layout.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/layout.js"
        )))),
        "pages/(task-workspace)/tasks/(detail)/(git)/compare/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/compare/page.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/compare/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/compare/page.js"
            ))))
        }
        "components/git-compare-browser.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/git-compare-browser.css.js"
        )))),
        "components/git-compare-browser.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/git-compare-browser.js"
        )))),
        "components/git-compare-tree.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/git-compare-tree.css.js"
        )))),
        "components/git-compare-tree.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/git-compare-tree.js"
        )))),
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/layout.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/layout.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/layout.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/layout.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/state.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/state.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.css.js"
            ))))
        }
        "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.js"
            ))))
        }
        "components/file-viewer/components/audio-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/audio-viewer.css.js"
        )))),
        "components/file-viewer/components/audio-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/audio-viewer.js"
        )))),
        "components/file-viewer/components/code-name-menu.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/code-name-menu.css.js"
            ))))
        }
        "components/file-viewer/components/code-name-menu.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/code-name-menu.js"
        )))),
        "components/file-viewer/components/code-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/code-viewer.css.js"
        )))),
        "components/file-viewer/components/code-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/code-viewer.js"
        )))),
        "components/file-viewer/components/code-viewer/components/minimap.css.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/code-viewer/components/minimap.css.js"
            ))))
        }
        "components/file-viewer/components/code-viewer/components/minimap.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/code-viewer/components/minimap.js"
            ))))
        }
        "components/file-viewer/components/code-viewer/components/minimap/bars.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/code-viewer/components/minimap/bars.js"
            ))))
        }
        "components/file-viewer/components/diff-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/diff-viewer.css.js"
        )))),
        "components/file-viewer/components/diff-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/diff-viewer.js"
        )))),
        "components/file-viewer/components/video-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/video-viewer.css.js"
        )))),
        "components/file-viewer/components/video-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/video-viewer.js"
        )))),
        "components/file-viewer/components/visual-diff.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/visual-diff.css.js"
        )))),
        "components/file-viewer/components/visual-diff.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/visual-diff.js"
        )))),
        "components/file-viewer/components/visual-diff/difference.js" => {
            Some(js(include_str!(concat!(
                env!("OUT_DIR"),
                "/frontend/components/file-viewer/components/visual-diff/difference.js"
            ))))
        }
        "components/file-viewer/components/zoom-control.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/zoom-control.css.js"
        )))),
        "components/file-viewer/components/zoom-control.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/zoom-control.js"
        )))),
        "components/file-viewer/components/details.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/details.css.js"
        )))),
        "components/file-viewer/components/details.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/components/details.js"
        )))),
        "components/copy-value.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/copy-value.css.js"
        )))),
        "components/copy-value.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/copy-value.js"
        )))),
        "components/file-viewer/code-names.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/code-names.js"
        )))),
        "components/file-viewer/preview-files.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/preview-files.js"
        )))),
        "components/file-viewer/syntax-spans.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer/syntax-spans.js"
        )))),
        "components/dom.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/dom.js"
        )))),
        "components/page-anchor.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/page-anchor.js"
        )))),
        "components/viewer-zoom.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/viewer-zoom.js"
        )))),
        "components/file-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer.css.js"
        )))),
        "components/file-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer.js"
        )))),
        "components/markdown-preview.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/markdown-preview.css.js"
        )))),
        "components/markdown-preview.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/markdown-preview.js"
        )))),
        "components/hwp-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/hwp-viewer.css.js"
        )))),
        "components/hwp-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/hwp-viewer.js"
        )))),
        "components/pdf-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pdf-viewer.css.js"
        )))),
        "components/pdf-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pdf-viewer.js"
        )))),
        "components/docx-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/docx-viewer.css.js"
        )))),
        "components/docx-viewer/components/document.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/docx-viewer/components/document.css.js"
        )))),
        "components/docx-viewer/components/document.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/docx-viewer/components/document.js"
        )))),
        "components/docx-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/docx-viewer.js"
        )))),
        "components/pptx-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pptx-viewer.css.js"
        )))),
        "components/pptx-viewer/components/document.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pptx-viewer/components/document.css.js"
        )))),
        "components/pptx-viewer/components/document.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pptx-viewer/components/document.js"
        )))),
        "components/pptx-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pptx-viewer.js"
        )))),
        "components/xlsx-viewer.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/xlsx-viewer.css.js"
        )))),
        "components/xlsx-viewer.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/xlsx-viewer.js"
        )))),
        "components/xlsx-viewer/window.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/xlsx-viewer/window.js"
        )))),
        "components/xlsx-viewer/workbook.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/xlsx-viewer/workbook.js"
        )))),
        "components/xlsx-viewer/components/sheet-tabs.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/xlsx-viewer/components/sheet-tabs.css.js"
        )))),
        "components/xlsx-viewer/components/sheet-tabs.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/xlsx-viewer/components/sheet-tabs.js"
        )))),
        "components/file-viewer-presentation.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/file-viewer-presentation.js"
        )))),
        "components/icons.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/icons.js"
        )))),
        "components/drawn-refs.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/drawn-refs.js"
        )))),
        "components/form-dialog.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/form-dialog.css.js"
        )))),
        "components/form-dialog.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/form-dialog.js"
        )))),
        "components/loading-text.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/loading-text.css.js"
        )))),
        "components/loading-text.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/loading-text.js"
        )))),
        "components/pagination.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pagination.css.js"
        )))),
        "components/pagination.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pagination.js"
        )))),
        "components/pagination/components/button.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pagination/components/button.css.js"
        )))),
        "components/pagination/components/button.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/pagination/components/button.js"
        )))),
        "components/terminal-view.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/terminal-view.css.js"
        )))),
        "components/terminal-view.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/terminal-view.js"
        )))),
        "components/terminal-view/touch-gesture.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/terminal-view/touch-gesture.js"
        )))),
        "components/terminal-view/word-range.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/terminal-view/word-range.js"
        )))),
        "components/select.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/select.css.js"
        )))),
        "components/select.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/select.js"
        )))),
        "components/segmented-control.css.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/segmented-control.css.js"
        )))),
        "components/segmented-control.js" => Some(js(include_str!(concat!(
            env!("OUT_DIR"),
            "/frontend/components/segmented-control.js"
        )))),
        _ => compiled_source_map(path).map(source_map),
    }
}

include!(concat!(env!("OUT_DIR"), "/source_maps.rs"));

fn css(body: &'static str) -> StaticAsset {
    StaticAsset {
        content_type: "text/css; charset=utf-8",
        body: body.as_bytes(),
    }
}

fn js(body: &'static str) -> StaticAsset {
    StaticAsset {
        content_type: "text/javascript; charset=utf-8",
        body: body.as_bytes(),
    }
}

fn js_bytes(body: &'static [u8]) -> StaticAsset {
    StaticAsset {
        content_type: "text/javascript; charset=utf-8",
        body,
    }
}

fn source_map(body: &'static [u8]) -> StaticAsset {
    StaticAsset {
        content_type: "application/json; charset=utf-8",
        body,
    }
}

fn manifest(body: &'static str) -> StaticAsset {
    StaticAsset {
        content_type: "application/manifest+json; charset=utf-8",
        body: body.as_bytes(),
    }
}

fn svg(body: &'static str) -> StaticAsset {
    StaticAsset {
        content_type: "image/svg+xml",
        body: body.as_bytes(),
    }
}

fn png(body: &'static [u8]) -> StaticAsset {
    StaticAsset {
        content_type: "image/png",
        body,
    }
}

fn woff2(body: &'static [u8]) -> StaticAsset {
    StaticAsset {
        content_type: "font/woff2",
        body,
    }
}

fn plain_text(body: &'static str) -> StaticAsset {
    StaticAsset {
        content_type: "text/plain; charset=utf-8",
        body: body.as_bytes(),
    }
}

#[cfg(test)]
mod tests {
    use super::get;
    use serde_json::Value;

    #[test]
    fn serves_the_compiled_workspace_navigation_modules() {
        let machine = get("pages/navigation-history/machine.js").expect("history execution module");
        assert_eq!(machine.content_type, "text/javascript; charset=utf-8");
        assert_eq!(
            machine.body,
            include_bytes!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/navigation-history/machine.js"
            ))
        );

        let policy = get("pages/navigation-history/policy.js").expect("workspace policy module");
        assert_eq!(policy.content_type, "text/javascript; charset=utf-8");
        assert_eq!(
            policy.body,
            include_bytes!(concat!(
                env!("OUT_DIR"),
                "/frontend/pages/navigation-history/policy.js"
            ))
        );
    }

    #[test]
    fn serves_every_module_the_installed_shell_precaches() {
        let worker = get("service-worker.js").unwrap();
        let (_, assets) = std::str::from_utf8(worker.body)
            .unwrap()
            .split_once("const APP_SHELL_ASSETS = [")
            .unwrap();
        let (assets, _) = assets.split_once("];").unwrap();
        for line in assets.lines() {
            let Some(path) = line.trim().strip_prefix("\"/assets/") else {
                continue;
            };
            let path = path.trim_end_matches(',').trim_end_matches('"');
            let asset = get(path).unwrap_or_else(|| panic!("missing shell asset {path}"));
            assert!(!asset.body.is_empty(), "{path}");
        }
    }

    #[test]
    fn serves_shared_style_assets() {
        for path in [
            "scoped-style.js",
            "component-styles/markdown-image-reserved.css.js",
            "component-styles/compact-icon-button.css.js",
            "component-styles/button.css.js",
            "component-styles/switch.css.js",
            "component-styles/details-popover.css.js",
            "pages/component-styles/busy-spin.css.js",
            "pages/(task-workspace)/component-styles/file-list-heading.css.js",
            "pages/(task-workspace)/component-styles/file-header.css.js",
            "component-styles/action-icon.css.js",
            "pages/(task-workspace)/component-styles/clipped-name.css.js",
            "pages/(task-workspace)/component-styles/unseen-complete.css.js",
        ] {
            let asset = get(path).expect("shared style asset");
            assert_eq!(asset.content_type, "text/javascript; charset=utf-8");
            assert!(!asset.body.is_empty());
        }
        assert!(get("scoped-style.test.js").is_none());
    }

    #[test]
    fn serves_lit_from_the_installed_packages() {
        for path in [
            "lit/index.js",
            "lit/async-directive.js",
            "lit/directives/keyed.js",
            "lit/directives/live.js",
            "lit/directives/repeat.js",
            "lit/directives/unsafe-html.js",
            "lit/decorators.js",
            "lit-html/lit-html.js",
            "lit-html/async-directive.js",
            "lit-html/directive.js",
            "lit-html/directive-helpers.js",
            "lit-html/directives/keyed.js",
            "lit-html/directives/live.js",
            "lit-html/directives/repeat.js",
            "lit-html/directives/unsafe-html.js",
            "lit-html/is-server.js",
            "lit-element/lit-element.js",
            "@lit/reactive-element/reactive-element.js",
            "@lit/reactive-element/css-tag.js",
            "@lit/reactive-element/decorators/base.js",
            "@lit/reactive-element/decorators/custom-element.js",
            "@lit/reactive-element/decorators/event-options.js",
            "@lit/reactive-element/decorators/property.js",
            "@lit/reactive-element/decorators/query-all.js",
            "@lit/reactive-element/decorators/query-assigned-elements.js",
            "@lit/reactive-element/decorators/query-assigned-nodes.js",
            "@lit/reactive-element/decorators/query-async.js",
            "@lit/reactive-element/decorators/query.js",
            "@lit/reactive-element/decorators/state.js",
        ] {
            let asset = get(path).unwrap_or_else(|| panic!("missing Lit asset {path}"));
            assert_eq!(asset.content_type, "text/javascript; charset=utf-8");
            // The body is the module itself: a license comment or a module statement.
            assert!(
                [b"/**".as_slice(), b"import", b"export"]
                    .iter()
                    .any(|start| asset.body.starts_with(start))
            );
        }
        assert!(get("lit-html/lit-html.js.map").is_none());
    }

    #[test]
    fn serves_typescript_modules_as_the_javascript_and_source_maps_tsc_writes() {
        for (path, registration) in [
            (
                "components/docx-viewer/components/document.js",
                r#"customElement("caffold-docx-document")"#,
            ),
            (
                "components/pptx-viewer/components/document.js",
                r#"customElement("caffold-pptx-document")"#,
            ),
            (
                "components/pagination.js",
                r#"customElement("caffold-pagination")"#,
            ),
            (
                "components/pagination/components/button.js",
                r#"customElement("caffold-pagination-button")"#,
            ),
        ] {
            let module = get(path).unwrap_or_else(|| panic!("missing TypeScript module {path}"));
            assert_eq!(module.content_type, "text/javascript; charset=utf-8");
            let source = std::str::from_utf8(module.body).expect("UTF-8 module");
            assert!(source.contains(registration));
            // tsc writes the decorators as calls of the helpers tslib holds.
            assert!(!source.contains("@property("));
            assert!(
                source.starts_with(r#"import { __esDecorate, __runInitializers } from "tslib";"#)
            );
            let map_name = format!("{}.map", path.rsplit('/').next().unwrap());
            assert!(source.ends_with(&format!("//# sourceMappingURL={map_name}")));

            let map = get(&format!("{path}.map"))
                .unwrap_or_else(|| panic!("missing source map for {path}"));
            assert_eq!(map.content_type, "application/json; charset=utf-8");
            let map: Value = serde_json::from_slice(map.body).expect("JSON source map");
            assert_eq!(map["sourceRoot"], "/assets/");
            assert_eq!(map["sources"][0], path.replace(".js", ".ts"));
            assert!(
                map["sourcesContent"][0]
                    .as_str()
                    .unwrap()
                    .contains("@property(")
            );
        }
        assert!(get("components/pagination.ts").is_none());
        assert!(get("action-hint-scope.d.ts").is_none());
        assert!(get("service-worker.js.map").is_none());
    }

    #[test]
    fn serves_a_shadow_root_stylesheet_as_the_module_the_build_writes_beside_it() {
        for (path, stylesheet) in [
            (
                "components/docx-viewer/components/document.css.js",
                include_str!("../../frontend/components/docx-viewer/components/document.css"),
            ),
            (
                "components/pptx-viewer/components/document.css.js",
                include_str!("../../frontend/components/pptx-viewer/components/document.css"),
            ),
            (
                "caffold-element/base.css.js",
                include_str!("../../frontend/caffold-element/base.css"),
            ),
            (
                "components/pagination.css.js",
                include_str!("../../frontend/components/pagination.css"),
            ),
            (
                "components/pagination/components/button.css.js",
                include_str!("../../frontend/components/pagination/components/button.css"),
            ),
        ] {
            let module = get(path).unwrap_or_else(|| panic!("missing stylesheet module {path}"));
            assert_eq!(module.content_type, "text/javascript; charset=utf-8");
            let text = serde_json::to_string(stylesheet).expect("stylesheet text");
            assert_eq!(
                std::str::from_utf8(module.body).expect("UTF-8 module"),
                format!(
                    "const sheet = new CSSStyleSheet();\nsheet.replaceSync({text});\nexport default sheet;\n"
                )
            );
        }
        // The components import their stylesheets; the document does not, but
        // it loads the base rules too.
        assert!(get("components/pagination.css").is_none());
        assert!(get("components/pagination/components/button.css").is_none());
        let base = get("caffold-element/base.css").expect("base stylesheet");
        assert_eq!(base.content_type, "text/css; charset=utf-8");
    }

    #[test]
    fn serves_the_stylesheets_of_components_in_shadow_roots_only_as_modules() {
        for path in [
            "action-hints/components/dialog.css",
            "components/docx-viewer.css",
            "components/file-navigator.css",
            "components/file-list.css",
            "components/file-tree.css",
            "components/file-viewer.css",
            "components/file-viewer/components/audio-viewer.css",
            "components/file-viewer/components/code-name-menu.css",
            "components/file-viewer/components/code-viewer.css",
            "components/file-viewer/components/code-viewer/components/minimap.css",
            "components/file-viewer/components/diff-viewer.css",
            "components/file-viewer/components/video-viewer.css",
            "components/file-viewer/components/visual-diff.css",
            "components/file-viewer/components/zoom-control.css",
            "components/file-viewer/components/details.css",
            "components/copy-value.css",
            "components/git-compare-browser.css",
            "components/git-compare-tree.css",
            "components/hwp-viewer.css",
            "components/loading-text.css",
            "components/markdown-preview.css",
            "components/pane-resizer.css",
            "components/pdf-viewer.css",
            "components/pptx-viewer.css",
            "components/segmented-control.css",
            "components/select.css",
            "components/split-view.css",
            "components/terminal-view.css",
            "components/xlsx-viewer.css",
            "components/xlsx-viewer/components/sheet-tabs.css",
            "keyboard-navigation/components/hud.css",
            "keyboard-navigation/components/presentation.css",
            "keyboard-navigation/components/selector.css",
            "keyboard-navigation/components/shortcut-dialog.css",
            "keyboard-navigation/components/shortcut-list.css",
            "pages/(task-workspace)/codex-status/components/reset-credit-dialog.css",
            "pages/(task-workspace)/codex-status/components/runtime-restart-dialog.css",
            "pages/(task-workspace)/codex-status/components/runtime-update-dialog.css",
            "pages/(task-workspace)/components/navigation.css",
            "pages/(task-workspace)/components/server-mark.css",
            "pages/(task-workspace)/components/update-task-dialog.css",
            "pages/(task-workspace)/components/conversation-switcher-button.css",
            "pages/(task-workspace)/components/conversation-switcher-dialog.css",
            "pages/(task-workspace)/components/language-server-install-dialog.css",
            "pages/(task-workspace)/components/browser-view/components/password-dialog.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/event-capsule.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.css",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.css",
            "pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.css",
            "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.css",
            "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.css",
            "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.css",
            "pages/(task-workspace)/tasks/(detail)/(review)/components/places.css",
            "pages/(task-workspace)/tasks/(detail)/components/git-menu.css",
            "pages/(task-workspace)/tasks/(detail)/components/header.css",
            "pages/(task-workspace)/layout.css",
            "pages/(task-workspace)/notes/components/document.css",
            "pages/(task-workspace)/notes/components/info.css",
            "pages/(task-workspace)/notes/components/info/components/copy-markdown.css",
            "pages/(task-workspace)/notes/components/info/components/copy-path.css",
            "pages/(task-workspace)/notes/components/info/components/download.css",
            "pages/(task-workspace)/notes/components/navigator.css",
            "pages/(task-workspace)/notes/layout.css",
            "pages/(task-workspace)/settings/about/page.css",
            "pages/(task-workspace)/settings/appearance/page.css",
            "pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.css",
            "pages/(task-workspace)/settings/components/runtime.css",
            "pages/(task-workspace)/settings/claude/page.css",
            "pages/(task-workspace)/settings/claude/components/update-dialog.css",
            "pages/(task-workspace)/settings/codex/page.css",
            "pages/(task-workspace)/settings/components/action-card.css",
            "pages/(task-workspace)/settings/components/alert.css",
            "pages/(task-workspace)/settings/components/note.css",
            "pages/(task-workspace)/settings/components/detail-list.css",
            "pages/(task-workspace)/settings/components/navigator.css",
            "pages/(task-workspace)/settings/components/navigator/components/item.css",
            "pages/(task-workspace)/settings/components/provider-list.css",
            "pages/(task-workspace)/settings/components/provider-list/components/key-dialog.css",
            "pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.css",
            "pages/(task-workspace)/settings/components/refresh-button.css",
            "pages/(task-workspace)/settings/files/page.css",
            "pages/(task-workspace)/settings/fonts/page.css",
            "pages/(task-workspace)/settings/language-servers/page.css",
            "pages/(task-workspace)/settings/grok/page.css",
            "pages/(task-workspace)/settings/antigravity/page.css",
            "pages/(task-workspace)/settings/goose/page.css",
            "pages/(task-workspace)/settings/goose/components/model-tree.css",
            "pages/(task-workspace)/settings/copilot/page.css",
            "pages/(task-workspace)/settings/muse/page.css",
            "pages/(task-workspace)/settings/decision-model/page.css",
            "pages/(task-workspace)/settings/keyboard/page.css",
            "pages/(task-workspace)/settings/layout.css",
            "pages/(task-workspace)/settings/name-and-icon/page.css",
            "pages/(task-workspace)/settings/notifications/page.css",
            "pages/(task-workspace)/settings/remote-access/page.css",
            "pages/(task-workspace)/settings/previews/page.css",
            "pages/(task-workspace)/settings/previews/components/proxy-port.css",
            "pages/(task-workspace)/components/preview-list.css",
            "pages/(task-workspace)/settings/voice/page.css",
            "pages/(task-workspace)/tasks/components/active-task-list.css",
            "pages/(task-workspace)/tasks/components/active-task-list/components/section.css",
            "pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.css",
            "pages/(task-workspace)/tasks/components/archived-delete-dialog.css",
            "pages/(task-workspace)/tasks/components/archived-task-list.css",
            "pages/(task-workspace)/components/(conversation)/composer.css",
            "pages/(task-workspace)/components/(conversation)/composer/components/attachments.css",
            "pages/(task-workspace)/components/(conversation)/composer/components/command-hint.css",
            "pages/(task-workspace)/components/(conversation)/composer/components/command-menu.css",
            "pages/(task-workspace)/components/(conversation)/composer/components/context-usage.css",
            "pages/(task-workspace)/components/voice-level-meter.css",
            "pages/(task-workspace)/components/(conversation)/content-dialog.css",
            "pages/(task-workspace)/components/(conversation)/image-preview-dialog.css",
            "pages/(task-workspace)/tasks/components/navigator.css",
            "pages/(task-workspace)/tasks/components/task-absence.css",
            "pages/(task-workspace)/tasks/components/task-create.css",
            "pages/(task-workspace)/tasks/components/directory-field.css",
            "pages/(task-workspace)/components/(conversation)/conversation-status-chip.css",
            "pages/(task-workspace)/tasks/components/task-store-recovery.css",
            "pages/(task-workspace)/components/(conversation)/turn-options.css",
            "pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.css",
            "pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.css",
            "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/loading-ring.css",
            "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/option-check.css",
            "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-button.css",
            "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-option.css",
            "pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-popover.css",
            "pages/(task-workspace)/tasks/layout.css",
            "pages/(task-workspace)/tasks/new/page.css",
            "pages/(task-workspace)/tasks/recovery/page.css",
            "pages/components/build-mismatch-alert.css",
            "pages/components/update-dialog.css",
            "pages/components/update-result-dialog.css",
            "pages/layout.css",
        ] {
            let module = get(&format!("{path}.js"))
                .unwrap_or_else(|| panic!("missing stylesheet module {path}.js"));
            assert_eq!(module.content_type, "text/javascript; charset=utf-8");
            assert!(
                module
                    .body
                    .starts_with(b"const sheet = new CSSStyleSheet();")
            );
            assert!(get(path).is_none(), "{path} is served as a stylesheet");
        }
    }

    #[test]
    fn serves_the_tslib_helpers_compiled_modules_import() {
        let tslib = get("tslib/tslib.es6.mjs").expect("tslib asset");
        assert_eq!(tslib.content_type, "text/javascript; charset=utf-8");
        let source = std::str::from_utf8(tslib.body).expect("UTF-8 module");
        assert!(source.contains("export function __esDecorate("));
        assert!(source.contains("export function __runInitializers("));
    }

    #[test]
    fn serves_pwa_icon_assets() {
        let manifest = get("manifest.webmanifest").expect("manifest asset");
        assert_eq!(
            manifest.content_type,
            "application/manifest+json; charset=utf-8"
        );
        assert!(manifest.body.starts_with(b"{\n"));

        let service_worker = get("service-worker.js").expect("service worker asset");
        assert_eq!(
            service_worker.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            service_worker
                .body
                .starts_with(b"\"use strict\";\nconst CACHE_NAME")
        );

        let build_info = get("build-info.js").expect("build info asset");
        assert_eq!(build_info.content_type, "text/javascript; charset=utf-8");
        assert!(build_info.body.starts_with(b"export const BUILD_INFO"));

        for path in ["icons/caffold.png", "icons/favicon-32.png"] {
            let icon = get(path).expect("PNG icon asset");
            assert_eq!(icon.content_type, "image/png");
            assert!(icon.body.starts_with(b"\x89PNG\r\n\x1a\n"));
        }

        for path in [
            "brand/github-invertocat-light.svg",
            "brand/antigravity-icon.svg",
            "brand/copilot.svg",
            "brand/muse.svg",
        ] {
            let brand_svg = get(path).expect("brand svg asset");
            assert_eq!(brand_svg.content_type, "image/svg+xml");
            assert!(brand_svg.body.starts_with(b"<svg"));
        }

        for path in [
            "brand/codex-template@2x.png",
            "brand/claude-template.png",
            "brand/grok-template.png",
        ] {
            let agent_brand = get(path).expect("agent brand asset");
            assert_eq!(agent_brand.content_type, "image/png");
            assert!(agent_brand.body.starts_with(b"\x89PNG\r\n\x1a\n"));
        }

        let codex_status_model =
            get("pages/(task-workspace)/codex-status/model.js").expect("Codex status model asset");
        assert_eq!(
            codex_status_model.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            std::str::from_utf8(codex_status_model.body)
                .unwrap()
                .contains("export function")
        );
        let codex_status_lifecycle = get("pages/(task-workspace)/codex-status/lifecycle.js")
            .expect("Codex status lifecycle asset");
        assert_eq!(
            codex_status_lifecycle.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(codex_status_lifecycle.body.starts_with(b"import "));

        for path in [
            "pages/(task-workspace)/components/browser-view/components/password-dialog.js",
            "pages/(task-workspace)/components/(conversation)/floating-conversation.js",
            "pages/(task-workspace)/tasks/(detail)/components/git-menu.js",
            "pages/(task-workspace)/tasks/(detail)/components/terminal-button.js",
            "pages/(task-workspace)/tasks/(detail)/terminal/page.js",
        ] {
            let task_button_js = get(path).expect("Task button js asset");
            assert_eq!(
                task_button_js.content_type,
                "text/javascript; charset=utf-8"
            );
            assert!(task_button_js.body.starts_with(b"import "));
        }

        assert!(get("pages/components/header-actions.js").is_none());
        assert!(get("pages/components/app-menu.js").is_none());
        assert!(get("pages/components/pathbar.js").is_none());

        let build_mismatch_alert =
            get("pages/components/build-mismatch-alert.js").expect("build mismatch alert js asset");
        assert_eq!(
            build_mismatch_alert.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(build_mismatch_alert.body.starts_with(b"import "));

        let pwa_update_lifecycle =
            get("pages/pwa-update-lifecycle.js").expect("PWA update lifecycle js asset");
        assert_eq!(
            pwa_update_lifecycle.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(pwa_update_lifecycle.body.starts_with(b"import "));

        for path in [
            "pages/pwa-update-lifecycle/diagnostics.js",
            "pages/pwa-update-lifecycle/machine.js",
            "pages/pwa-update-lifecycle/runtime.js",
        ] {
            let asset = get(path).expect("PWA update private module asset");
            assert_eq!(asset.content_type, "text/javascript; charset=utf-8");
        }

        let update_dialog =
            get("pages/components/update-dialog.js").expect("update dialog js asset");
        assert_eq!(update_dialog.content_type, "text/javascript; charset=utf-8");
        assert!(update_dialog.body.starts_with(b"import "));

        for path in [
            "pages/components/update-result-dialog.js",
            "pages/(task-workspace)/components/update-task-dialog.js",
            "pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.js",
            "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.js",
            "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.js",
            "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.js",
            "pages/(task-workspace)/components/language-server-install-dialog.js",
        ] {
            let dialog = get(path).expect("update dialog js asset");
            assert_eq!(dialog.content_type, "text/javascript; charset=utf-8");
        }

        assert!(get("pages/components/about-dialog.js").is_none());
        assert!(get("pages/components/about-dialog.css").is_none());

        let settings_module = get("settings.js").expect("settings module asset");
        assert_eq!(
            settings_module.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(settings_module.body.starts_with(b"import "));

        let theme_module = get("theme.js").expect("theme module asset");
        assert_eq!(theme_module.content_type, "text/javascript; charset=utf-8");
        assert!(
            std::str::from_utf8(theme_module.body)
                .unwrap()
                .contains("export function getThemeState")
        );

        let fonts_module = get("fonts.js").expect("fonts module asset");
        assert_eq!(fonts_module.content_type, "text/javascript; charset=utf-8");
        assert!(fonts_module.body.starts_with(b"import "));

        for path in [
            "fonts/GeistSans-Variable.woff2",
            "fonts/GeistMonoNerdFontMono-Regular.woff2",
            "fonts/GeistMonoNerdFontMono-Bold.woff2",
        ] {
            let font = get(path).unwrap_or_else(|| panic!("{path} font asset"));
            assert_eq!(font.content_type, "font/woff2");
            assert!(font.body.starts_with(b"wOF2"));
        }
        for path in ["fonts/GeistSans-OFL.txt", "fonts/GeistMonoNerdFont-OFL.txt"] {
            let license = get(path).unwrap_or_else(|| panic!("{path} license asset"));
            assert_eq!(license.content_type, "text/plain; charset=utf-8");
            assert!(
                String::from_utf8_lossy(license.body).contains("SIL Open Font License"),
                "{path} carries the OFL text"
            );
        }

        // Every other font is a preset the host downloads from its upstream project.
        assert!(get("fonts/JetBrainsMono-Regular.woff2").is_none());
        assert!(get("fonts/Inter-Variable.woff2").is_none());

        let settings_page = get("pages/(task-workspace)/settings/appearance/page.js")
            .expect("settings appearance page js asset");
        assert_eq!(settings_page.content_type, "text/javascript; charset=utf-8");
        assert!(settings_page.body.starts_with(b"import "));

        for path in [
            "keyboard-navigation.js",
            "keyboard-navigation/control.js",
            "keyboard-navigation/context.js",
            "keyboard-navigation/model.js",
            "keyboard-navigation/shortcuts.js",
            "keyboard-navigation/components/hud.js",
            "keyboard-navigation/components/selector.js",
            "keyboard-navigation/components/presentation.js",
            "keyboard-navigation/components/shortcut-list.js",
            "keyboard-navigation/components/shortcut-dialog.js",
            "chunked-fetch.js",
            "chunked-fetch/cell-scheduler.js",
            "chunked-fetch/in-flight-limit.js",
            "chunked-fetch/transfer.js",
            "components/file-viewer/syntax-spans.js",
            "components/file-viewer/code-names.js",
            "components/file-viewer/components/audio-viewer.js",
            "components/file-viewer/components/code-name-menu.js",
            "components/file-viewer/components/code-viewer/components/minimap.js",
            "components/file-viewer/components/video-viewer.js",
            "components/file-viewer/components/visual-diff/difference.js",
            "components/file-viewer/components/zoom-control.js",
            "components/file-viewer/components/details.js",
            "components/copy-value.js",
            "pages/(task-workspace)/tasks/(detail)/(review)/layout/code-names.js",
            "api.js",
            "api/agents.js",
            "api/decision-model.js",
            "api/files.js",
            "api/fonts.js",
            "api/git.js",
            "api/github.js",
            "api/language-servers.js",
            "api/live.js",
            "api/notes.js",
            "api/push.js",
            "api/request.js",
            "api/response-error.js",
            "api/server.js",
            "api/task-detail.js",
            "api/tasks.js",
            "api/terminal.js",
            "api/voice.js",
            "action-hints.js",
            "action-hints/control.js",
            "action-hints/declarations.js",
            "action-hints/model.js",
            "action-hints/components/dialog.js",
            "pages/(task-workspace)/notes/layout.js",
            "pages/(task-workspace)/notes/layout/selection.js",
            "pages/(task-workspace)/notes/components/document.js",
            "pages/(task-workspace)/notes/components/info.js",
            "pages/(task-workspace)/notes/components/info/components/copy-markdown.js",
            "pages/(task-workspace)/notes/components/info/components/copy-path.js",
            "pages/(task-workspace)/notes/components/info/components/download.js",
            "pages/(task-workspace)/notes/components/navigator.js",
            "pages/(task-workspace)/notes/tree.js",
            "pages/(task-workspace)/settings/layout.js",
            "pages/(task-workspace)/settings/components/navigator.js",
            "pages/(task-workspace)/settings/components/navigator/components/item.js",
            "pages/(task-workspace)/settings/keyboard/page.js",
            "pages/(task-workspace)/settings/files/page.js",
            "pages/(task-workspace)/settings/fonts/page.js",
            "pages/(task-workspace)/settings/fonts/lifecycle.js",
            "pages/(task-workspace)/settings/language-servers/page.js",
            "pages/(task-workspace)/settings/language-servers/lifecycle.js",
            "pages/(task-workspace)/language-servers.js",
            "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions/language-servers.js",
            "pages/(task-workspace)/settings/notifications/page.js",
            "pages/(task-workspace)/settings/name-and-icon/page.js",
            "pages/(task-workspace)/settings/name-and-icon/lifecycle.js",
            "pages/(task-workspace)/settings/remote-access/page.js",
            "pages/(task-workspace)/settings/previews/page.js",
            "pages/(task-workspace)/settings/previews/components/proxy-port.js",
            "pages/(task-workspace)/components/preview-list.js",
            "pages/(task-workspace)/settings/remote-access/tailscale.js",
            "pages/(task-workspace)/settings/voice/page.js",
            "pages/(task-workspace)/settings/voice/lifecycle.js",
            "pages/(task-workspace)/settings/decision-model/page.js",
            "pages/(task-workspace)/settings/decision-model/lifecycle.js",
            "pages/(task-workspace)/settings/codex/page.js",
            "pages/(task-workspace)/codex-status/components/reset-credit-dialog.js",
            "pages/(task-workspace)/settings/claude/page.js",
            "pages/(task-workspace)/settings/claude/display.js",
            "pages/(task-workspace)/settings/claude/lifecycle.js",
            "pages/(task-workspace)/settings/claude/components/update-dialog.js",
            "pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.js",
            "pages/(task-workspace)/settings/components/runtime.js",
            "pages/(task-workspace)/settings/grok/page.js",
            "pages/(task-workspace)/settings/antigravity/page.js",
            "pages/(task-workspace)/settings/goose/page.js",
            "pages/(task-workspace)/settings/goose/components/model-tree.js",
            "pages/(task-workspace)/settings/copilot/page.js",
            "pages/(task-workspace)/settings/muse/page.js",
            "pages/(task-workspace)/settings/copilot/usage.js",
            "pages/(task-workspace)/settings/grok/display.js",
            "pages/(task-workspace)/settings/about/page.js",
            "pages/(task-workspace)/tasks/components/directory-field/control.js",
            "pages/(task-workspace)/tasks/components/directory-path.js",
        ] {
            let asset = get(path).unwrap_or_else(|| panic!("missing frontend asset {path}"));
            assert_eq!(asset.content_type, "text/javascript; charset=utf-8");
            // The body is the module itself, not an HTML error page. A module
            // with no imports of its own opens with what it exports.
            assert!(asset.body.starts_with(b"import ") || asset.body.starts_with(b"export "));
        }

        let scroll_scope = get("scroll-scope.js").expect("Scroll scope module asset");
        assert_eq!(scroll_scope.content_type, "text/javascript; charset=utf-8");
        assert!(scroll_scope.body.starts_with(b"import {"));

        // Its only import is a type, so the module opens with its description.
        let server_identity = get("server-identity.js").expect("server identity module asset");
        assert_eq!(
            server_identity.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(server_identity.body.starts_with(b"/**"));

        let notification_lifecycle =
            get("pages/(task-workspace)/settings/notifications/lifecycle.js")
                .expect("settings notification lifecycle asset");
        assert_eq!(
            notification_lifecycle.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            std::str::from_utf8(notification_lifecycle.body)
                .unwrap()
                .contains("export const")
        );

        let runtime_restart_dialog =
            get("pages/(task-workspace)/codex-status/components/runtime-restart-dialog.js")
                .expect("Codex runtime restart dialog asset");
        assert_eq!(
            runtime_restart_dialog.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(runtime_restart_dialog.body.starts_with(b"import "));

        let runtime_update_dialog =
            get("pages/(task-workspace)/codex-status/components/runtime-update-dialog.js")
                .expect("Codex runtime update dialog asset");
        assert_eq!(
            runtime_update_dialog.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(runtime_update_dialog.body.starts_with(b"import "));

        let app_shell_layout = get("pages/layout.js").expect("app shell layout js asset");
        assert_eq!(
            app_shell_layout.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(app_shell_layout.body.starts_with(b"import "));

        assert!(get("pages/(review-workspace)/layout.css").is_none());

        let git_review_layout = get("pages/(task-workspace)/tasks/(detail)/(git)/layout.js")
            .expect("git review layout js");
        assert_eq!(
            git_review_layout.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(git_review_layout.body.starts_with(b"import "));
        assert!(
            git_review_layout
                .body
                .windows(b"caffold-task-git-layout".len())
                .any(|window| window == b"caffold-task-git-layout")
        );
        let pane_resizer = get("components/pane-resizer.js").expect("pane resizer js");
        assert_eq!(pane_resizer.content_type, "text/javascript; charset=utf-8");
        assert!(
            pane_resizer
                .body
                .windows(b"caffold-pane-resizer".len())
                .any(|window| window == b"caffold-pane-resizer")
        );
        let split_view = get("components/split-view.js").expect("split view js");
        assert_eq!(split_view.content_type, "text/javascript; charset=utf-8");
        assert!(
            split_view
                .body
                .windows(b"caffold-split-view".len())
                .any(|window| window == b"caffold-split-view")
        );

        let compare_page = get("pages/(task-workspace)/tasks/(detail)/(git)/compare/page.js")
            .expect("compare page js");
        assert_eq!(compare_page.content_type, "text/javascript; charset=utf-8");
        assert!(compare_page.body.starts_with(b"import "));
        assert!(
            compare_page
                .body
                .windows(b"caffold-git-compare-page".len())
                .any(|window| window == b"caffold-git-compare-page")
        );
        let compare_browser = get("components/git-compare-browser.js").expect("compare browser js");
        assert_eq!(
            compare_browser.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            compare_browser
                .body
                .windows(b"caffold-git-compare-browser".len())
                .any(|window| window == b"caffold-git-compare-browser")
        );
        let compare_tree = get("components/git-compare-tree.js").expect("compare tree js");
        assert_eq!(compare_tree.content_type, "text/javascript; charset=utf-8");
        assert!(
            compare_tree
                .body
                .windows(b"caffold-git-compare-tree".len())
                .any(|window| window == b"caffold-git-compare-tree")
        );
        assert!(
            get("pages/(task-workspace)/tasks/(detail)/(git)/compare/components/compare-tree.js")
                .is_none()
        );

        let task_workspace_layout =
            get("pages/(task-workspace)/layout.js").expect("task workspace layout js");
        assert_eq!(
            task_workspace_layout.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(task_workspace_layout.body.starts_with(b"import "));
        assert!(
            task_workspace_layout
                .body
                .windows(b"caffold-task-workspace".len())
                .any(|window| window == b"caffold-task-workspace")
        );
        for (path, marker) in [
            (
                "pages/(task-workspace)/live-updates.js",
                b"WorkspaceLiveUpdates".as_slice(),
            ),
            (
                "pages/(task-workspace)/live-updates/lifecycle.js",
                b"LIVE_CONNECTION_NODE".as_slice(),
            ),
        ] {
            let asset = get(path).expect("workspace live update asset");
            assert_eq!(asset.content_type, "text/javascript; charset=utf-8");
            assert!(
                asset
                    .body
                    .windows(marker.len())
                    .any(|window| window == marker)
            );
        }
        let task_workspace_navigation = get("pages/(task-workspace)/components/navigation.js")
            .expect("task workspace navigation js");
        assert_eq!(
            task_workspace_navigation.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            task_workspace_navigation
                .body
                .windows(b"caffold-task-workspace-navigation".len())
                .any(|window| window == b"caffold-task-workspace-navigation")
        );

        let tasks_page = get("pages/(task-workspace)/tasks/layout.js").expect("tasks layout js");
        assert_eq!(tasks_page.content_type, "text/javascript; charset=utf-8");
        assert!(tasks_page.body.starts_with(b"import "));
        assert!(
            tasks_page
                .body
                .windows(b"caffold-tasks-page".len())
                .any(|window| window == b"caffold-tasks-page")
        );

        let tasks_runtime_state =
            get("pages/(task-workspace)/runtime-state.js").expect("tasks runtime state js");
        assert_eq!(
            tasks_runtime_state.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            std::str::from_utf8(tasks_runtime_state.body)
                .unwrap()
                .contains("export const TASK_TRANSPORT_STATE")
        );
        for path in [
            "pages/(task-workspace)/task-events.js",
            "pages/(task-workspace)/task-format.js",
            "pages/(task-workspace)/tasks/task-list-model.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/entries.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/event-rows.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/turn-rows.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/window.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/reading-position.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/model.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/active-turn.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command/model.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call/model.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group/model.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/runs.js",
        ] {
            let asset = get(path).unwrap_or_else(|| panic!("missing Task state module {path}"));
            assert_eq!(
                asset.content_type, "text/javascript; charset=utf-8",
                "{path}"
            );
            let source = std::str::from_utf8(asset.body).expect("UTF-8 module");
            assert!(
                source.lines().any(|line| line.starts_with("export ")),
                "{path} must export its Task state API"
            );
        }

        let tasks_markdown =
            get("pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.js")
                .expect("tasks markdown component js");
        assert_eq!(
            tasks_markdown.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            tasks_markdown
                .body
                .windows(b"caffold-markdown".len())
                .any(|window| window == b"caffold-markdown")
        );
        let code_block =
            get("pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.js")
                .expect("tasks code-block component js");
        assert_eq!(code_block.content_type, "text/javascript; charset=utf-8");
        assert!(
            code_block
                .body
                .windows(b"navigator.clipboard".len())
                .any(|window| window == b"navigator.clipboard")
        );

        let tasks_navigator = get("pages/(task-workspace)/tasks/components/navigator.js")
            .expect("tasks navigator component js");
        assert_eq!(
            tasks_navigator.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            tasks_navigator
                .body
                .windows(b"caffold-task-navigator".len())
                .any(|window| window == b"caffold-task-navigator")
        );
        for (path, marker) in [
            (
                "pages/(task-workspace)/tasks/components/active-task-list.js",
                b"caffold-active-task-list".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/active-task-list/list-read.js",
                b"superseded".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/active-task-list/move-list-item.js",
                b"moveBefore".as_slice(),
            ),
            (
                "pages/(task-workspace)/list-fold.js",
                b"foldedGroups".as_slice(),
            ),
            (
                "pages/(task-workspace)/list-reorder.js",
                b"ListReorder".as_slice(),
            ),
            (
                "pages/(task-workspace)/bots/components/navigator/reorder.js",
                b"BotListReorder".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/active-task-list/reorder.js",
                b"TaskListReorder".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.js",
                b"caffold-active-task-row".as_slice(),
            ),
            (
                "pages/(task-workspace)/unseen-complete.js",
                b"task-unseen-complete".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/active-task-list/components/section.js",
                b"caffold-active-task-section".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/archived-task-list.js",
                b"caffold-archived-task-list".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-status-chip.js",
                b"caffold-conversation-status-chip".as_slice(),
            ),
        ] {
            let task_list_asset = get(path).expect("task list component asset");
            assert_eq!(
                task_list_asset.content_type,
                "text/javascript; charset=utf-8"
            );
            assert!(
                task_list_asset
                    .body
                    .windows(marker.len())
                    .any(|window| window == marker)
            );
        }

        for path in [
            "pages/(task-workspace)/tasks/(detail)/(task)/layout/archive.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/conversation.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/conversation/projection.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/detail-value.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/held-turn-choices.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/history.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/state.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload/paths.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/discards.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/task-metadata.js",
            "pages/(task-workspace)/components/(conversation)/conversation-pane/turn-interrupt.js",
        ] {
            let asset = get(path).expect("task conversation owner asset");
            assert_eq!(asset.content_type, "text/javascript; charset=utf-8");
        }
        let task_detail_session =
            get("pages/(task-workspace)/conversation-session.js").expect("task detail session js");
        assert_eq!(
            task_detail_session.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            task_detail_session
                .body
                .windows(b"TaskDetailSession".len())
                .any(|window| window == b"TaskDetailSession")
        );

        for (path, marker) in [
            (
                "pages/(task-workspace)/tasks/stream.js",
                b"TaskStreamLifecycle".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/stream/machine.js",
                b"TASK_STREAM_NODE".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/turn-options/picker-popover.js",
                b"constrainPickerPopover".as_slice(),
            ),
        ] {
            let asset = get(path).expect("shared task stream js");
            assert_eq!(asset.content_type, "text/javascript; charset=utf-8");
            assert!(
                asset
                    .body
                    .windows(marker.len())
                    .any(|window| window == marker)
            );
        }

        for (path, tag) in [
            (
                "pages/(task-workspace)/components/(conversation)/composer.js",
                b"caffold-composer".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/turn-options.js",
                b"caffold-turn-options".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.js",
                b"caffold-model-picker".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.js",
                b"caffold-permission-picker".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/directory-field.js",
                b"caffold-task-directory-field".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/archived-delete-dialog.js",
                b"caffold-task-archived-delete-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/conversation-switcher-dialog.js",
                b"caffold-conversation-switcher-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/content-dialog.js",
                b"caffold-content-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/image-preview-dialog.js",
                b"caffold-image-preview-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/task-store-recovery.js",
                b"caffold-task-store-recovery".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/task-absence.js",
                b"caffold-task-absence".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane.css.js",
                b".task-conversation-pane".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane.js",
                b"caffold-conversation-pane".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.js",
                b"caffold-follow-up-composer-dock".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.js",
                b"caffold-current-plan".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.js",
                b"caffold-current-plan-document-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.css.js",
                b".task-follow-up-composer-notice".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.js",
                b"caffold-task-detail-notice".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.css.js",
                b".task-domain-pending".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.js",
                b"caffold-conversation".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.js",
                b"caffold-older-history".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.js",
                b"caffold-active-turn".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.js",
                b"caffold-assistant-message".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.js",
                b"caffold-assistant-message-suggested-prompts".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.js",
                b"caffold-message-attachments".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.js",
                b"caffold-user-message".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.js",
                b"caffold-changed-files".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.js",
                b"caffold-command-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.js",
                b"caffold-tool-call-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.js",
                b"caffold-tool-call-piece".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.js",
                b"caffold-agent-message-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.js",
                b"caffold-markdown-preview-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.js",
                b"caffold-mermaid-preview-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.js",
                b"caffold-mermaid-diagram".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.js",
                b"caffold-approval".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.js",
                b"caffold-command".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/event-capsule.js",
                b"caffold-event-capsule".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.js",
                b"caffold-run-group".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.js",
                b"caffold-thinking".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.js",
                b"caffold-tool-call".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.js",
                b"caffold-work-details".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/layout.js",
                b"caffold-detail-layout".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/layout/repository-surfaces.js",
                b"RepositorySurfaces".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/layout/review-cache.js",
                b"ReviewCache".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/layout/routes.js",
                b"routeFromRepository".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/layout/subject.js",
                b"DetailSubject".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/layout/terminal-navigation.js",
                b"TerminalNavigation".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/components/header.js",
                b"caffold-detail-header".as_slice(),
            ),
            (
                "components/segmented-control.js",
                b"caffold-segmented-control".as_slice(),
            ),
            ("components/select.js", b"caffold-select".as_slice()),
            (
                "components/file-viewer/preview-files.js",
                b"PreviewFiles".as_slice(),
            ),
            (
                "components/file-viewer/components/visual-diff.js",
                b"caffold-visual-diff".as_slice(),
            ),
            (
                "components/xlsx-viewer/components/sheet-tabs.js",
                b"caffold-xlsx-sheet-tabs".as_slice(),
            ),
            (
                "components/loading-text.js",
                b"caffold-loading-text".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(section)/layout.js",
                b"caffold-section-detail".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.js",
                b"caffold-section-conversation-shortcuts".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.js",
                b"caffold-conversation-fork-dialog".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.js",
                b"caffold-section-github-shortcuts".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(section)/components/summary.js",
                b"caffold-section-detail-summary".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/components/task-create.js",
                b"caffold-task-create".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/new/page.js",
                b"caffold-task-new".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(task)/layout.js",
                b"caffold-task-detail".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(task)/components/summary.js",
                b"caffold-task-detail-summary".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.js",
                b"caffold-task-detail-info".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.js",
                b"caffold-task-detail-info-actions".as_slice(),
            ),
            ("components/copy-value.js", b"caffold-copy-value".as_slice()),
            (
                "pages/(task-workspace)/tasks/(detail)/(review)/layout.js",
                b"caffold-task-review".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.js",
                b"caffold-review-working-tree-changes".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.js",
                b"caffold-review-branch-changes".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.js",
                b"caffold-review-selected-file".as_slice(),
            ),
            (
                "pages/(task-workspace)/tasks/(detail)/(review)/components/places.js",
                b"caffold-review-places".as_slice(),
            ),
        ] {
            let asset = get(path).expect("tasks component js");
            assert_eq!(asset.content_type, "text/javascript; charset=utf-8");
            assert!(asset.body.windows(tag.len()).any(|window| window == tag));
        }

        for (path, marker) in [
            (
                "pages/(task-workspace)/components/voice-level-meter.js",
                b"caffold-voice-level-meter".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/composer/components/attachments.js",
                b"caffold-composer-attachments".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/composer/components/command-hint.js",
                b"caffold-command-hint".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/composer/components/command-menu.js",
                b"caffold-command-menu".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/composer/components/context-usage.js",
                b"caffold-context-usage".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/composer/voice-input.js",
                b"VoiceInput".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/composer/voice-recorder.js",
                b"VoiceRecorder".as_slice(),
            ),
            (
                "pages/(task-workspace)/components/(conversation)/composer/voice-worklet.js",
                b"caffold-voice-capture".as_slice(),
            ),
        ] {
            let asset = get(path).expect("voice input js");
            assert_eq!(asset.content_type, "text/javascript; charset=utf-8");
            assert!(
                asset
                    .body
                    .windows(marker.len())
                    .any(|window| window == marker)
            );
        }

        for path in [
            "/assets/components/file-viewer/preview-files.js",
            "/assets/pages/(task-workspace)/live-updates.js",
            "/assets/pages/(task-workspace)/live-updates/lifecycle.js",
            "/assets/pages/(task-workspace)/tasks/stream.js",
            "/assets/pages/(task-workspace)/tasks/stream/machine.js",
            "/assets/pages/(task-workspace)/tasks/components/active-task-list.css",
            "/assets/pages/(task-workspace)/tasks/components/active-task-list.js",
            "/assets/pages/(task-workspace)/tasks/components/active-task-list/list-read.js",
            "/assets/pages/(task-workspace)/tasks/components/active-task-list/move-list-item.js",
            "/assets/pages/(task-workspace)/tasks/components/active-task-list/reorder.js",
            "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section.css",
            "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section.js",
            "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.css",
            "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.js",
            "/assets/pages/(task-workspace)/component-styles/clipped-name.css",
            "/assets/pages/(task-workspace)/component-styles/unseen-complete.css",
            "/assets/pages/(task-workspace)/unseen-complete.js",
            "/assets/pages/(task-workspace)/tasks/components/archived-task-list.css",
            "/assets/pages/(task-workspace)/tasks/components/archived-task-list.js",
            "/assets/pages/(task-workspace)/components/(conversation)/conversation-status-chip.css",
            "/assets/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js",
            "/assets/pages/(task-workspace)/tasks/components/task-store-recovery.css",
            "/assets/pages/(task-workspace)/tasks/components/task-store-recovery.js",
            "/assets/pages/(task-workspace)/tasks/components/task-absence.css",
            "/assets/pages/(task-workspace)/tasks/components/task-absence.js",
            "/assets/pages/(task-workspace)/tasks/(detail)/layout/repository-surfaces.js",
            "/assets/pages/(task-workspace)/tasks/(detail)/layout/routes.js",
            "/assets/pages/(task-workspace)/tasks/(detail)/layout/subject.js",
            "/assets/pages/(task-workspace)/tasks/(detail)/layout/terminal-navigation.js",
            "/assets/pages/(task-workspace)/tasks/(detail)/components/header.css.js",
            "/assets/pages/(task-workspace)/tasks/(detail)/components/header.js",
            "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.css.js",
            "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.js",
            "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.css.js",
            "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.js",
            "/assets/pages/(task-workspace)/task-store-status.js",
            "/assets/pages/(task-workspace)/task-store-status/model.js",
            "/assets/pages/(task-workspace)/task-store-status/lifecycle.js",
            "/assets/pages/(task-workspace)/components/voice-level-meter.css",
            "/assets/pages/(task-workspace)/components/voice-level-meter.js",
            "/assets/pages/(task-workspace)/components/(conversation)/composer/voice-input.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/picker-popover.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.css.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.css.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/loading-ring.css.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/option-check.css.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-button.css.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-option.css.js",
            "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-popover.css.js",
            "/assets/pages/(task-workspace)/components/(conversation)/composer/components/attachments.css",
            "/assets/pages/(task-workspace)/components/(conversation)/composer/components/attachments.js",
            "/assets/pages/(task-workspace)/components/(conversation)/composer/components/command-hint.css",
            "/assets/pages/(task-workspace)/components/(conversation)/composer/components/command-hint.js",
            "/assets/pages/(task-workspace)/components/(conversation)/composer/components/command-menu.css",
            "/assets/pages/(task-workspace)/components/(conversation)/composer/components/command-menu.js",
            "/assets/pages/(task-workspace)/components/(conversation)/composer/components/context-usage.css",
            "/assets/pages/(task-workspace)/components/(conversation)/composer/components/context-usage.js",
            "/assets/pages/(task-workspace)/components/browser-view/components/password-dialog.js",
            "/assets/pages/(task-workspace)/components/browser-view/components/password-dialog.locale.js",
            "/assets/pages/(task-workspace)/components/browser-view/components/password-dialog.css.js",
            "/assets/pages/(task-workspace)/codex-status/lifecycle.js",
            "/assets/pages/(task-workspace)/codex-status/components/reset-credit-dialog.css",
            "/assets/pages/(task-workspace)/codex-status/components/reset-credit-dialog.js",
        ] {
            assert!(
                service_worker
                    .body
                    .windows(path.len())
                    .any(|window| window == path.as_bytes()),
                "service worker is missing {path}"
            );
        }

        for (path, prefix) in [] {
            let asset = get(path).expect("tasks component css");
            assert_eq!(asset.content_type, "text/css; charset=utf-8");
            assert!(asset.body.starts_with(prefix));
        }
        assert!(get("pages/tasks/page.js").is_none());
        assert!(get("pages/tasks/page.css").is_none());

        let diff_changes_tree =
            get("pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.js")
                .expect("integrated review changes tree js");
        assert_eq!(
            diff_changes_tree.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            diff_changes_tree
                .body
                .windows(b"caffold-git-diff-changes-tree".len())
                .any(|window| window == b"caffold-git-diff-changes-tree")
        );
        assert!(get("components/git-diff-browser.js").is_none());
        assert!(get("pages/(task-workspace)/tasks/(detail)/(git)/diff/page.js").is_none());

        let github_review_layout = get("pages/(task-workspace)/tasks/(detail)/(github)/layout.js")
            .expect("github review layout js");
        assert_eq!(
            github_review_layout.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(github_review_layout.body.starts_with(b"import "));
        assert!(
            github_review_layout
                .body
                .windows(b"caffold-task-github-layout".len())
                .any(|window| window == b"caffold-task-github-layout")
        );
        let github_markdown =
            get("pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.js")
                .expect("github markdown component js");
        assert_eq!(
            github_markdown.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(github_markdown.body.starts_with(b"import "));
        assert!(
            github_markdown
                .body
                .windows(b"caffold-github-markdown".len())
                .any(|window| window == b"caffold-github-markdown")
        );

        let issues_layout =
            get("pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.js")
                .expect("issues layout js");
        assert_eq!(issues_layout.content_type, "text/javascript; charset=utf-8");
        assert!(issues_layout.body.starts_with(b"import "));
        assert!(
            issues_layout
                .body
                .windows(b"caffold-github-issues-layout".len())
                .any(|window| window == b"caffold-github-issues-layout")
        );

        let issues_list_page =
            get("pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.js")
                .expect("issues list page js");
        assert_eq!(
            issues_list_page.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(issues_list_page.body.starts_with(b"import "));
        assert!(
            issues_list_page
                .body
                .windows(b"caffold-github-issues-list-page".len())
                .any(|window| window == b"caffold-github-issues-list-page")
        );

        let issue_detail_page =
            get("pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.js")
                .expect("issue detail page js");
        assert_eq!(
            issue_detail_page.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(issue_detail_page.body.starts_with(b"import "));
        assert!(
            issue_detail_page
                .body
                .windows(b"caffold-github-issue-detail-page".len())
                .any(|window| window == b"caffold-github-issue-detail-page")
        );

        let github_task_start_dialog =
            get("pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.js")
                .expect("github task start dialog js");
        assert_eq!(
            github_task_start_dialog.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            github_task_start_dialog
                .body
                .windows(b"caffold-github-task-start-dialog".len())
                .any(|window| window == b"caffold-github-task-start-dialog")
        );
        let github_issue_task_source = get(
            "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.js",
        )
        .expect("github issue task source js");
        assert!(
            github_issue_task_source
                .body
                .windows(b"caffold-github-issue-task-source".len())
                .any(|window| window == b"caffold-github-issue-task-source")
        );
        let github_pull_task_source = get(
            "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.js",
        )
        .expect("github pull task source js");
        assert!(
            github_pull_task_source
                .body
                .windows(b"caffold-github-pull-task-source".len())
                .any(|window| window == b"caffold-github-pull-task-source")
        );
        assert!(get("components/github-issues-list.js").is_none());
        assert!(get("components/github-issue-viewer.js").is_none());
        assert!(get("components/github-markdown.js").is_none());

        let pulls_layout = get("pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.js")
            .expect("pulls layout js");
        assert_eq!(pulls_layout.content_type, "text/javascript; charset=utf-8");
        assert!(pulls_layout.body.starts_with(b"import "));
        assert!(
            pulls_layout
                .body
                .windows(b"caffold-github-pulls-layout".len())
                .any(|window| window == b"caffold-github-pulls-layout")
        );

        let pulls_list_page =
            get("pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.js")
                .expect("pulls list page js");
        assert_eq!(
            pulls_list_page.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(pulls_list_page.body.starts_with(b"import "));
        assert!(
            pulls_list_page
                .body
                .windows(b"caffold-github-pulls-list-page".len())
                .any(|window| window == b"caffold-github-pulls-list-page")
        );

        let pull_detail_page =
            get("pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.js")
                .expect("pull detail page js");
        assert_eq!(
            pull_detail_page.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(pull_detail_page.body.starts_with(b"import "));
        assert!(
            pull_detail_page
                .body
                .windows(b"caffold-github-pull-detail-page".len())
                .any(|window| window == b"caffold-github-pull-detail-page")
        );

        let pull_files_page =
            get("pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.js")
                .expect("pull files page js");
        assert_eq!(
            pull_files_page.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(pull_files_page.body.starts_with(b"import "));
        assert!(
            pull_files_page
                .body
                .windows(b"caffold-github-pull-files-page".len())
                .any(|window| window == b"caffold-github-pull-files-page")
        );
        let pull_files_tree =
            get("pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.js")
                .expect("pull files tree js");
        assert_eq!(
            pull_files_tree.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(pull_files_tree.body.starts_with(b"import "));
        assert!(
            pull_files_tree
                .body
                .windows(b"caffold-github-pull-files-tree".len())
                .any(|window| window == b"caffold-github-pull-files-tree")
        );
        assert!(get("components/github-pulls-list.js").is_none());
        assert!(get("components/github-pull-viewer.js").is_none());
        assert!(get("components/github-pull-files-tree.js").is_none());

        assert!(get("pages/files/page.js").is_none());
        assert!(get("components/file-browser.js").is_none());

        let file_navigator_component =
            get("components/file-navigator.js").expect("file navigator component js asset");
        assert_eq!(
            file_navigator_component.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(file_navigator_component.body.starts_with(b"import "));
        assert!(
            file_navigator_component
                .body
                .windows(b"caffold-file-navigator".len())
                .any(|window| window == b"caffold-file-navigator")
        );

        for asset in ["page.js", "page.css.js", "page.locale.js"] {
            let path = format!("pages/(task-workspace)/bots/(detail)/files/{asset}");
            assert!(get(&path).is_some(), "{path}");
        }

        for suffix in ["js", "css.js", "locale.js"] {
            let path = format!(
                "pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.{suffix}"
            );
            assert!(get(&path).is_some(), "{path}");
        }
        for asset in [
            "schedule-conditions.js",
            "schedule-read.js",
            "schedule-conditions.locale.js",
            "components/(schedule)/run-outcome.js",
            "components/(schedule)/run-outcome.css.js",
            "components/(schedule)/run-outcome.locale.js",
            "components/(schedule)/schedule-details.js",
            "components/(schedule)/schedule-details.css.js",
            "components/(schedule)/schedule-details.locale.js",
            "components/(schedule)/schedule-dialog.js",
            "components/(schedule)/schedule-dialog.css.js",
            "components/(schedule)/schedule-dialog.locale.js",
            "components/(schedule)/schedule-calendar.js",
            "components/(schedule)/schedule-calendar.css.js",
            "components/(schedule)/schedule-calendar.locale.js",
            "components/(schedule)/schedule-calendar/components/day.js",
            "components/(schedule)/schedule-calendar/components/day.css.js",
            "components/(schedule)/schedule-calendar/components/day.locale.js",
            "components/(schedule)/schedule-calendar/components/month-picker.js",
            "components/(schedule)/schedule-calendar/components/month-picker.css.js",
            "components/(schedule)/schedule-calendar/components/month-picker.locale.js",
            "calendar/page.js",
            "calendar/page.css.js",
            "calendar/page.locale.js",
            "calendar/components/bot-filter.js",
            "calendar/components/bot-filter.css.js",
            "calendar/components/bot-filter.locale.js",
            "components/(schedule)/schedule-calendar/month.js",
            "components/(schedule)/schedule-calendar/month-read.js",
            "calendar/bot-choice.js",
            "schedule-days.js",
            "components/(schedule)/schedule-items.js",
            "components/(schedule)/schedule-items.css.js",
            "components/(schedule)/schedule-items.locale.js",
            "components/(schedule)/schedule-items/open-item.js",
        ] {
            let path = format!("pages/(task-workspace)/bots/{asset}");
            assert!(get(&path).is_some(), "{path}");
        }
        for asset in [
            "board/component-styles/labels.css.js",
            "board/component-styles/list-item-button.css.js",
            "board/components/graph.css.js",
            "board/components/graph.js",
            "board/components/graph.locale.js",
            "board/components/graph/components/minimap.css.js",
            "board/components/graph/components/minimap.js",
            "board/components/graph/components/minimap/projection.js",
            "board/components/issue-dialog.css.js",
            "board/components/issue-dialog.js",
            "board/components/issue-dialog.locale.js",
            "board/components/list-item.css.js",
            "board/components/list-item.js",
            "board/components/task-state.css.js",
            "board/components/task-state.js",
            "board/components/task-state.locale.js",
            "board/components/tools.css.js",
            "board/components/tools.js",
            "board/components/tools.locale.js",
            "board/geometry.js",
            "board/page.css.js",
            "board/page.js",
            "board/page.locale.js",
            "board/presentation.js",
            "board/presentation.locale.js",
            "board/routing.js",
        ] {
            let path = format!("pages/(task-workspace)/bots/(detail)/{asset}");
            assert!(get(&path).is_some(), "{path}");
        }
        for asset in [
            "automation.js",
            "automation.css.js",
            "automation.locale.js",
            "automation/history.js",
        ] {
            let path = format!(
                "pages/(task-workspace)/bots/(detail)/components/bot-header/components/{asset}"
            );
            assert!(get(&path).is_some(), "{path}");
        }

        let file_list_component =
            get("components/file-list.js").expect("file list component js asset");
        assert_eq!(
            file_list_component.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(file_list_component.body.starts_with(b"import "));
        assert!(
            file_list_component
                .body
                .windows(b"caffold-file-list".len())
                .any(|window| window == b"caffold-file-list")
        );
        let file_tree_component =
            get("components/file-tree.js").expect("file tree component js asset");
        assert_eq!(
            file_tree_component.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(file_tree_component.body.starts_with(b"import "));
        assert!(
            file_tree_component
                .body
                .windows(b"caffold-file-tree".len())
                .any(|window| window == b"caffold-file-tree")
        );
        let file_status_module = get("file-status.js").expect("file status js asset");
        assert_eq!(
            file_status_module.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(
            file_status_module
                .body
                .windows(b"fileStatusPresentation".len())
                .any(|window| window == b"fileStatusPresentation")
        );
        assert!(get("pages/files/components/list.js").is_none());
        assert!(get("pages/files/components/list.css").is_none());
        let watch_module = get("watch.js").expect("watch js asset");
        assert_eq!(watch_module.content_type, "text/javascript; charset=utf-8");
        assert!(
            watch_module
                .body
                .windows(b"subscribeToWatch".len())
                .any(|window| window == b"subscribeToWatch")
        );
        assert!(get("file-status.test.js").is_none());
        assert!(get("watch.test.js").is_none());
        assert!(get("pages/(task-workspace)/codex-status/model.test.js").is_none());
        assert!(get("pages/(task-workspace)/task-format.test.js").is_none());

        let log_layout = get("pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.js")
            .expect("git log layout js asset");
        assert_eq!(log_layout.content_type, "text/javascript; charset=utf-8");
        assert!(log_layout.body.starts_with(b"import "));
        assert!(
            log_layout
                .body
                .windows(b"caffold-git-log-layout".len())
                .any(|window| window == b"caffold-git-log-layout")
        );
        let log_list_page = get("pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.js")
            .expect("log list page js asset");
        assert_eq!(log_list_page.content_type, "text/javascript; charset=utf-8");
        assert!(log_list_page.body.starts_with(b"import "));
        assert!(
            log_list_page
                .body
                .windows(b"caffold-git-log-list-page".len())
                .any(|window| window == b"caffold-git-log-list-page")
        );
        let log_commit_page =
            get("pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.js")
                .expect("log commit page js asset");
        assert_eq!(
            log_commit_page.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(log_commit_page.body.starts_with(b"import "));
        assert!(
            log_commit_page
                .body
                .windows(b"caffold-git-log-commit-page".len())
                .any(|window| window == b"caffold-git-log-commit-page")
        );
        let commit_tree_component = get(
            "pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.js",
        )
        .expect("commit changes tree component js asset");
        assert_eq!(
            commit_tree_component.content_type,
            "text/javascript; charset=utf-8"
        );
        assert!(commit_tree_component.body.starts_with(b"import "));
        assert!(
            commit_tree_component
                .body
                .windows(b"caffold-commit-changes-tree".len())
                .any(|window| window == b"caffold-commit-changes-tree")
        );
        assert!(get("components/file-navigator/components/list.js").is_none());
        assert!(get("components/log-list.js").is_none());
        assert!(get("components/commit-changes-tree.js").is_none());
        assert!(
            get("pages/(task-workspace)/tasks/(detail)/(git)/(log)/components/list.js").is_none()
        );
        assert!(
            get("pages/(task-workspace)/tasks/(detail)/(git)/(log)/components/commit-tree.js")
                .is_none()
        );

        let png = get("icons/icon-192.png").expect("png icon asset");
        assert_eq!(png.content_type, "image/png");
        assert!(png.body.starts_with(b"\x89PNG\r\n\x1a\n"));
    }
}
