use std::collections::HashSet;

use serde_json::json;

use super::*;

#[test]
fn menu_strings_zh_returns_chinese() {
    let l = menu_strings(Locale::Zh);
    assert_eq!(l.file, "文件");
    assert_eq!(l.new, "新建");
    assert_eq!(l.save, "保存");
    assert_eq!(l.open_recent, "最近打开");
    assert_eq!(l.no_recent, "无最近文件");
    assert_eq!(l.clear_recents, "清除菜单");
    assert_eq!(l.check_updates, "检查更新…");
    assert_eq!(l.export_diagnostics, "导出诊断信息…");
    assert_eq!(l.open_log_folder, "打开日志目录");
}

#[test]
fn menu_strings_en_returns_english() {
    let l = menu_strings(Locale::En);
    assert_eq!(l.file, "File");
    assert_eq!(l.new, "New");
    assert_eq!(l.save, "Save");
    assert_eq!(l.check_updates, "Check for Updates…");
    assert_eq!(l.export_diagnostics, "Export Diagnostics…");
    assert_eq!(l.open_log_folder, "Open Log Folder");
}

#[test]
fn menu_strings_ja_and_ko_return_localized_labels() {
    let ja = menu_strings(Locale::Ja);
    assert_eq!(ja.preferences, "設定…");
    assert_eq!(ja.file, "ファイル");
    assert_eq!(ja.edit, "編集");
    assert_eq!(ja.format, "フォーマット");
    assert_eq!(ja.view, "表示");
    assert_eq!(ja.window, "ウインドウ");
    assert_eq!(ja.quit, "oh-my-mdを終了");

    let ko = menu_strings(Locale::Ko);
    assert_eq!(ko.preferences, "설정…");
    assert_eq!(ko.file, "파일");
    assert_eq!(ko.edit, "편집");
    assert_eq!(ko.format, "서식");
    assert_eq!(ko.view, "보기");
    assert_eq!(ko.window, "윈도우");
    assert_eq!(ko.quit, "oh-my-md 종료");
}

#[test]
fn menu_strings_all_locales_are_non_empty_and_distinct() {
    let locales = [Locale::En, Locale::Zh, Locale::Ja, Locale::Ko];
    let tables: [&'static MenuLabels; 4] = locales.map(menu_strings);

    for l in tables {
        let &MenuLabels {
            app_menu,
            preferences,
            file,
            new,
            new_window,
            open_file,
            quick_open,
            open_folder,
            open_recent,
            no_recent,
            clear_recents,
            close,
            save,
            save_as,
            version_history,
            export,
            export_html,
            export_pdf,
            export_image,
            edit,
            find,
            find_in_document,
            search_in_folder,
            format,
            bold,
            italic,
            underline,
            strikethrough,
            inline_code,
            code_block,
            heading_1,
            heading_2,
            heading_3,
            heading_4,
            heading_5,
            heading_6,
            unordered_list,
            ordered_list,
            blockquote,
            insert_link,
            insert_image,
            view,
            show_source_code,
            show_hide_sidebar,
            show_hide_outline,
            typewriter_mode,
            focus_mode,
            toggle_theme,
            load_custom_css,
            window,
            minimize,
            zoom,
            toggle_full_screen,
            bring_all_to_front,
            undo,
            redo,
            cut,
            copy,
            paste,
            paste_plain_text,
            select_all,
            about,
            build,
            check_updates,
            export_diagnostics,
            open_log_folder,
            services,
            hide,
            hide_others,
            show_all,
            quit,
        } = l;
        let all_fields = [
            app_menu,
            preferences,
            file,
            new,
            new_window,
            open_file,
            quick_open,
            open_folder,
            open_recent,
            no_recent,
            clear_recents,
            close,
            save,
            save_as,
            version_history,
            export,
            export_html,
            export_pdf,
            export_image,
            edit,
            find,
            find_in_document,
            search_in_folder,
            format,
            bold,
            italic,
            underline,
            strikethrough,
            inline_code,
            code_block,
            heading_1,
            heading_2,
            heading_3,
            heading_4,
            heading_5,
            heading_6,
            unordered_list,
            ordered_list,
            blockquote,
            insert_link,
            insert_image,
            view,
            show_source_code,
            show_hide_sidebar,
            show_hide_outline,
            typewriter_mode,
            focus_mode,
            toggle_theme,
            load_custom_css,
            window,
            minimize,
            zoom,
            toggle_full_screen,
            bring_all_to_front,
            undo,
            redo,
            cut,
            copy,
            paste,
            paste_plain_text,
            select_all,
            about,
            build,
            check_updates,
            export_diagnostics,
            open_log_folder,
            services,
            hide,
            hide_others,
            show_all,
            quit,
        ];
        assert!(all_fields.iter().all(|field| !field.is_empty()));
    }

    let distinct_extractors: [fn(&MenuLabels) -> &'static str; 12] = [
        |l| l.preferences,
        |l| l.file,
        |l| l.edit,
        |l| l.format,
        |l| l.view,
        |l| l.window,
        |l| l.open_file,
        |l| l.save_as,
        |l| l.undo,
        |l| l.copy,
        |l| l.check_updates,
        |l| l.quit,
    ];
    for extract in distinct_extractors {
        let unique: HashSet<&str> = tables.into_iter().map(extract).collect();
        assert_eq!(unique.len(), 4);
    }
}

#[test]
fn menu_strings_zh_returns_format_view_window_chinese() {
    let l = menu_strings(Locale::Zh);
    assert_eq!(l.edit, "编辑");
    assert_eq!(l.find, "查找");
    assert_eq!(l.format, "格式");
    assert_eq!(l.bold, "加粗");
    assert_eq!(l.italic, "斜体");
    assert_eq!(l.underline, "下划线");
    assert_eq!(l.code_block, "代码块");
    assert_eq!(l.view, "视图");
    assert_eq!(l.show_source_code, "显示源码");
    assert_eq!(l.window, "窗口");
    assert_eq!(l.minimize, "最小化");
}

#[test]
fn menu_strings_en_returns_format_view_window_english() {
    let l = menu_strings(Locale::En);
    assert_eq!(l.format, "Format");
    assert_eq!(l.bold, "Bold");
    assert_eq!(l.underline, "Underline");
    assert_eq!(l.view, "View");
    assert_eq!(l.window, "Window");
}

#[test]
fn menu_strings_unknown_falls_back_to_en() {
    let l = menu_strings(Locale::from_code(Some("fr")));
    assert_eq!(l.file, "File");
}

#[test]
fn menu_state_defaults() {
    let s = MenuState::default();
    assert_eq!(s.locale, Locale::En);
    assert!(s.recents.is_empty());
    assert!(s.view_states.is_empty());
    assert!(s.focused.is_none());
}

#[test]
fn only_the_focused_window_owns_the_global_menubar() {
    // No window recorded yet: the first state to arrive is shown, so a
    // single-window session still syncs before any focus event lands.
    assert!(owns_menubar(None, "main"));
    // Two editor windows with different toggles: the unfocused one's push must
    // not repaint the global menu with its own checkmarks.
    assert!(owns_menubar(Some("main"), "main"));
    assert!(!owns_menubar(Some("main"), "editor-2"));
}

#[test]
fn menu_strings_localizes_predefined_items() {
    let z = menu_strings(Locale::Zh);
    assert_eq!(z.undo, "撤销");
    assert_eq!(z.copy, "拷贝");
    assert_eq!(z.select_all, "全选");
    assert_eq!(z.quit, "退出 oh-my-md");
    let e = menu_strings(Locale::En);
    assert_eq!(e.undo, "Undo");
    assert_eq!(e.copy, "Copy");
    assert_eq!(e.quit, "Quit oh-my-md");
}

#[test]
fn focused_label_prefers_mru_then_any_registered_window() {
    let mut r = crate::windows::WindowRegistry::default();
    assert_eq!(focused_label(&r, &[]), None);
    r.register("main");
    r.register("editor-2");
    r.note_focused("main");
    assert_eq!(
        focused_label(&r, &["main".to_string(), "editor-2".to_string()]),
        Some("main".to_string())
    );
    let mut r2 = crate::windows::WindowRegistry::default();
    r2.register("editor-2");
    // `register` seeds the MRU head, so a window never explicitly focused
    // is still the MRU pick; note_focused just re-moves it to the front.
    r2.note_focused("editor-2");
    assert_eq!(
        focused_label(&r2, &["editor-2".to_string()]),
        Some("editor-2".to_string())
    );
    // Fallback: the registry's focused label has no live webview anymore
    // (window destroyed before its Destroyed/unregister ran) — route to
    // any live webview instead of dropping the command.
    let mut r3 = crate::windows::WindowRegistry::default();
    r3.register("editor-2");
    r3.register("main"); // "main" becomes the MRU head, but only editor-2 is live
    assert_eq!(
        focused_label(&r3, &["editor-2".to_string()]),
        Some("editor-2".to_string())
    );
}

#[test]
fn view_menu_state_serializes_flat_keys() {
    let state = ViewMenuState {
        source: true,
        sidebar: false,
        outline: true,
        typewriter: false,
        focus: true,
    };
    assert_eq!(
        serde_json::to_value(&state).unwrap(),
        json!({"source": true, "sidebar": false, "outline": true, "typewriter": false, "focus": true})
    );
}
