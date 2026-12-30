use crate::locale::Locale;

pub(super) struct TrustedLinkDialogCopy {
    pub(super) open_markdown_title: &'static str,
    pub(super) open_markdown_body: &'static str,
    pub(super) open_external_title: &'static str,
    pub(super) open_external_body: &'static str,
    pub(super) confirm_label: &'static str,
    pub(super) cancel_label: &'static str,
}

const COPY_EN: TrustedLinkDialogCopy = TrustedLinkDialogCopy {
    open_markdown_title: "Open Linked Markdown Document",
    open_markdown_body:
        "This link points to a Markdown document outside the current folder. Open it in oh-my-md?",
    open_external_title: "Open Linked File",
    open_external_body: "Open this linked file with the default system application?",
    confirm_label: "Open",
    cancel_label: "Cancel",
};

const COPY_ZH: TrustedLinkDialogCopy = TrustedLinkDialogCopy {
    open_markdown_title: "打开链接的 Markdown 文档",
    open_markdown_body: "此链接指向当前文件夹范围之外的 Markdown 文档，是否在 oh-my-md 中打开？",
    open_external_title: "打开链接的文件",
    open_external_body: "是否使用系统默认应用程序打开此链接文件？",
    confirm_label: "打开",
    cancel_label: "取消",
};

const COPY_JA: TrustedLinkDialogCopy = TrustedLinkDialogCopy {
    open_markdown_title: "リンク先のMarkdownドキュメントを開く",
    open_markdown_body:
        "このリンクは現在のフォルダ外のMarkdownドキュメントを指しています。oh-my-mdで開きますか？",
    open_external_title: "リンク先のファイルを開く",
    open_external_body: "このリンク先ファイルをシステムのデフォルトアプリケーションで開きますか？",
    confirm_label: "開く",
    cancel_label: "キャンセル",
};

const COPY_KO: TrustedLinkDialogCopy = TrustedLinkDialogCopy {
    open_markdown_title: "연결된 Markdown 문서 열기",
    open_markdown_body:
        "이 링크는 현재 폴더 외부의 Markdown 문서를 가리킵니다. oh-my-md에서 열까요?",
    open_external_title: "연결된 파일 열기",
    open_external_body: "이 연결된 파일을 시스템 기본 애플리케이션으로 열까요?",
    confirm_label: "열기",
    cancel_label: "취소",
};

pub(super) fn trusted_dialog_copy(locale: Option<&str>) -> &'static TrustedLinkDialogCopy {
    match Locale::from_code(locale) {
        Locale::En => &COPY_EN,
        Locale::Zh => &COPY_ZH,
        Locale::Ja => &COPY_JA,
        Locale::Ko => &COPY_KO,
    }
}
