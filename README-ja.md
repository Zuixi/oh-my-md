<div align="center">
  <img src="docs/images/logo.png" width="110" alt="oh-my-md アプリアイコン" />

# oh-my-md — 高速なオープンソースMarkdownエディター

**無料・ローカルファースト・ソース忠実なライブプレビュー対応Markdownエディター — Tauri 2とCodeMirror 6で構築され、75万行の大規模ドキュメントでも軽快に動作します。**

[**最新リリースをダウンロード →**](https://github.com/Zuixi/oh-my-md/releases/latest) · [機能](#機能) · [パフォーマンス](#パフォーマンス) · [ショートカット](#キーボードショートカット) · [ドキュメント](#ドキュメント) · [ロードマップ](#ロードマップ)

[English](./README.md) · [简体中文](./README-zh.md) · 日本語 · [한국어](./README-ko.md)

[![CI](https://github.com/Zuixi/oh-my-md/actions/workflows/ci.yml/badge.svg)](https://github.com/Zuixi/oh-my-md/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/Zuixi/oh-my-md)](https://github.com/Zuixi/oh-my-md/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Zuixi/oh-my-md/total)](https://github.com/Zuixi/oh-my-md/releases)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
![Platform](https://img.shields.io/badge/platform-macOS%20·%20Windows%20·%20Linux-black)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](./CONTRIBUTING.md)

</div>

![oh-my-md ライブデモ：リアルタイムMarkdown折りたたみ、⌘Eによる瞬時のライブ⇄ソース切り替え、表のセル内直接編集、KaTeX数式ポップアップのライブ編集](docs/images/demo.gif)

<table>
  <tr>
    <td align="center"><strong>ダークテーマ（デフォルト）</strong></td>
    <td align="center"><strong>ライトテーマ</strong></td>
  </tr>
  <tr>
    <td><img src="docs/images/hero-dark.png" alt="oh-my-md ダークテーマ：ファイルツリー、アウトライン、表、KaTeX数式、Mermaid図" /></td>
    <td><img src="docs/images/hero-light.png" alt="oh-my-md ライトテーマ：ファイルツリー、アウトライン、表、KaTeX数式、Mermaid図" /></td>
  </tr>
</table>

## なぜoh-my-mdなのか？

多くのMarkdownエディターは2つの妥協のどちらかを選びます。ソースとプレビューを左右に並べる分割ペインか、見た目は美しくても保存時に元のバイト列を静かに書き換えてしまうリッチテキスト形式かです。そしてプロトタイプだけなら週末に作れますが、5万行の実用ファイル、複雑な表、CJK IME、あるいは外部からの同時変更に直面した瞬間、粗い設計の綻びが一気に露呈します。

**oh-my-mdはそのどちらの妥協もしません。**無料・Apache-2.0ライセンス、軽量なTauri 2シェルで包み、設計初日からソース忠実性・データ安全性・超大規模ドキュメントへの対応を徹底して作り上げました。

- **純粋なソース忠実性（クリーンなGit diff）** — ライブプレビューは生の`.md`バイト列に対する投影であり、保存時にリスト・エスケープ・表を勝手に整形し直すリッチテキストASTではありません。表のセル内編集でさえ、バイト最小の構文範囲パッチのみを適用します。
- **アーキテクチャレベルのデータ安全性** — Rustによる二重検証アトミック保存、外部変更およびシンボリックリンク競合の検出、複数下書きのクラッシュ復旧、ウィンドウ単位のセッション復元、ローカルのバージョン履歴スナップショットを備えています。
- **実証済みの大規模ドキュメント性能** — 表示領域ウィンドウ化されたライブ描画、ストリーミング読み込み、ホットパスでのO(doc)処理ゼロを実現。**20 MB / 75万行ファイル（ソースモード）で打鍵p95は2 ms**で、内蔵ベンチマークから自分で検証できます。
- **難しいUXの細部まで解決** — レンダリング済みの表セルを直接クリックして編集、精密な選択ジオメトリ（描画ブロックをまたいでも正確なMarkdownをコピー）、Notion/Word/Webからのスマート貼り付け（`rowspan`/`colspan`を含む複雑な表にも対応）、ライブKaTeXポップアップ編集、そして徹底検証したCJK IME処理。
- **全OSで印刷品質のエクスポート** — 自己完結型HTML（ローカル画像とスタイルをインライン化、リモート画像はURLを保持）、**ページ分割対応ネイティブPDF**、**1x/2x/3x高DPI PNG**をmacOS・Windows・Linuxの全プラットフォームで提供し、ライブプレビューと1:1で一致します。
- **軽量なフットプリント** — Tauri 2はブラウザエンジンを同梱せずOSのシステムWebView上で動作するため、Windowsインストーラーは約7 MBに収まります。

## 機能

**執筆とライブプレビュー**
- **真のライブプレビュー** — 入力に合わせてMarkdown記号がレンダリング表示へと自然に切り替わります。`⌘E`によるソースモードへの切り替えは通常のノートで1 ms未満（カーソル周辺シード構築、20 MBでもp95約6 ms）で、元のバイト列には一切触れません
- **完全なCommonMark + GFM対応** — 表、タスクリスト、脚注（クリックでジャンプ・元の位置へ復帰）、取り消し線、`==ハイライト==`、`<mark>`、`<u>`、`:gemoji:`補完
- **セル内表編集とスマート貼り付け** — レンダリングされた表セルを直接クリックしてバイト最小の範囲パッチで編集でき、ブラウザ・Notion・Feishu・WordからのリッチHTML貼り付け（`rowspan`/`colspan`を含む複雑な表にも対応）もクリーンなMarkdownへ変換します
- **リッチブロック** — インラインCodeMirror LaTeXポップアップエディター付きのライブ**KaTeX数式**、**Mermaid図**、**Shiki**シンタックスハイライト
- **快適な入力体験** — 設定可能な自動補完（括弧・引用符・Markdown記法）、タイプライターモードとフォーカスモード、そして徹底対応した**CJK IME**と日本語・中国語に隣接するアンダースコア記法（`__粗体__`）

**ファイル、ワークスペースとデータ安全性**
- **単一ファイル優先、ワークスペースも充実** — 任意の`.md`ファイルをダブルクリックですぐに開けます。フォルダを開けば仮想化ファイルツリー、インライン新規作成・名前変更、クイックオープン（`⌘P`）、正規表現対応の検索・置換（`⌘F` / `⌘H`）、フォルダ内検索（`⇧⌘F`）、アウトラインパネル、タブ機能を利用できます
- **ローカル画像管理** — 貼り付け、ドラッグ＆ドロップ、またはファイル選択で画像を挿入し、ドキュメント横の`assets/`フォルダへ自動保存します
- **下書きを失わない設計** — 競合安全なアトミック保存、外部変更の検出、複数下書きのクラッシュ復旧、ウィンドウ単位のセッション復元、ローカルのバージョン履歴スナップショット
- **プライバシーとオプトイン診断** — アカウント不要・テレメトリなし。診断ログはデフォルトでオフになっており、必要なときだけ秘匿化済みの診断情報バンドルをエクスポートできます（[トラブルシューティング（英語）](./docs/guides/troubleshooting-en.md)および[SECURITY.md](./SECURITY.md)を参照）

**エクスポート（macOS · Windows · Linux）**
- **HTML・ページ分割対応ネイティブPDF・PNG**をmacOS・Windows・Linuxの全環境で提供し、ライブプレビューのKaTeX数式、Shikiコードハイライト、表（複雑なHTMLテーブルを含む）、Mermaid図をそのまま保持します
- **PDFページ設定** — 用紙サイズ（A4/レター）、縦向き/横向き、カスタム余白、見出しでの改ページ、オプションのヘッダーとページ番号を設定可能
- **高DPI PNG** — 設定画面からエクスポート幅（640–1920 CSS px）と1x/2x/3xの画質倍率を指定可能

**外観と多言語対応**
- ライト、ダーク、システムに従うテーマ（OSのネイティブウィンドウ装飾やコードテーマと連動）に加え、English・简体中文・日本語・한국어のUIを搭載
- 公開CSSトークンによるカスタムCSSテーマに対応 — `html[data-theme="dark"|"light"]`上で`--omd-bg`、`--omd-fg`、`--omd-link`、`--omd-cursor`、`--omd-selection-bg`、`--omd-selection-bg-unfocused`や`--omd-syn-*`構文パレットを上書きできます

## パフォーマンス

約束はひとつだけです。**エディターの都合でドキュメントを分割する必要はもうありません。**

- ライブプレビューとソースモードのどちらでも、キー入力遅延は16 msのフレーム予算内に収まります — **350 KBの装飾付きノート（4,800段落）でライブp95は約2.5 ms、1.3 MB（13,600段落）でもライブp95は約2.5 msのままです**
- ライブ描画は**2,000行または100 KBを超えると表示領域ウィンドウ化**されるため、これら2つの規模帯で1打鍵あたりのコストはファイルサイズに応じて増えません
- `⌘E`のモード切り替えは文書全体ではなくカーソル中心のシードのみを構築します — **通常のノートで1 ms未満**、**20 MBでもp95約6 ms**。サイズ非依存の定数ではなく、実測に基づく正直な上限値です
- 最大規模帯では安全性を優先します。10 MB / 38万行まではウィンドウ化ライブ編集を維持し、20 MB / 75万行は**ソースモード・読み取り専用規模帯**として位置づけ、ライブプレビューは意図的に保証対象外としています

| ドキュメント | 打鍵p95（ライブ / ソース） | メインスレッド読み込み（ライブ） |
| --- | --- | --- |
| 350 KB · 4,800段落（装飾付き） | ~2.5 / 2 ms | ~10 ms |
| 1.3 MB · 13,600段落（装飾付き） | ~2.5 / 2 ms¹ | ~8 ms |
| 10 MB · 38万行 | ~2.5 / 2 ms¹ | ~15 ms |
| 20 MB · 75万行 | — / 2 ms² | ~30 ms |

¹ 表示領域ウィンドウ化ライブ描画：表示ウィンドウと剪定マージン内のみが装飾を保持するため、コストは文書全体ではなく表示領域に比例します。
² ソース / 読み取り専用規模帯 — 編集の応答性は維持されますが、このサイズでのライブプレビューは保証対象外です。

数値はMシリーズマシン上で内蔵advisoryベンチマークを実行した結果です（ウィンドウ化規模帯の実行ごとのp95は2.5〜3.2 msの範囲）。`pnpm --filter @omd/engine bench`を実行してご自身の環境でも確認できます。ブロッキング回帰ゲートは`pnpm check:perf`です。

## 1.0の対象範囲と非目標

1.0は意図的に**単一マシン向けデスクトップMarkdownエディター**に焦点を絞っています。

- **対象範囲内** — 生のMarkdown上での真のライブ編集、競合安全なローカルファイル処理（アトミック保存、外部変更とシンボリックリンクの検出、クラッシュ復旧、バージョン履歴スナップショット）、macOS・Windows・LinuxでのネイティブHTML / ページ分割PDF / PNGエクスポート、そして超大規模ドキュメントでも軽快なワークスペース。
- **1.0の明確な非目標** — プラグインランタイム、クラウド同期とリアルタイム共同編集、モバイルアプリ、AI執筆アシスタント。中途半端に組み込むのではなく意図的に見送っています。隠れた同期もバックグラウンドアップロードも、シェル内のアシスタントUIもありません。

この方針の背景には、「ローカルでソースに忠実な編集体験こそ徹底的に磨き上げる価値がある」という考えがあります。今すぐプラグイン、同期、AIアシスタントが必要な場合は、汎用エディターの方が適しています。

## ダウンロード

[**GitHub Releasesから最新のoh-my-mdをダウンロード →**](https://github.com/Zuixi/oh-my-md/releases/latest)

| プラットフォーム | ダウンロード | 備考 |
| --- | --- | --- |
| macOS | Universal `.dmg` | Apple SiliconとIntel Macの両方に対応する単一パッケージ |
| Windows x64 | `-setup.exe` | 公開しているWindowsパッケージはNSISインストーラーのみです。管理環境向けは下の注記を参照してください |
| Linux x64 | `.AppImage` または `.deb` | AppImageはポータブル形式、debはDebian/Ubuntu系向けです |

> **以前にMSI版をインストールしていた場合：** `-setup.exe`ウィザードを1回実行してください。古いMSIインストールのアンインストール手順を案内します。完了後にデスクトップへショートカットが2つ表示された場合は古い方を削除してください。MSIパッケージはリリース配布を終了しています。管理環境ではソースからビルドできます（`pnpm --filter @omd/desktop tauri build --bundles msi`）。詳細は[docs/guides/windows-installer.md](./docs/guides/windows-installer.md)を参照してください。

### 未署名パッケージに関する警告

現在のリリースは**コード署名されていません**。必ず本リポジトリのGitHub Releasesページからのみダウンロードし、可能な限り公開されている`SHA256SUMS.txt`で検証してください。GatekeeperやSmartScreenをシステム全体で無効にしないでください。

**macOS（Gatekeeper）：** `.dmg`を開いてoh-my-mdを「アプリケーション」にドラッグし、起動を試みます。macOSによってブロックされた場合は、**システム設定 → プライバシーとセキュリティ**を開き、ブロックされたアプリがoh-my-mdであることを確認したうえで**このまま開く**を選択してください。またはFinderでアプリをControlキーを押しながらクリックし、**開く**を選択します。Gatekeeperをシステム全体で無効化するコマンドは使用しないでください。

**Windows（SmartScreen）：** Microsoft Defender SmartScreenが表示された場合は、アプリ名およびインストーラーが本GitHubリポジトリ由来であることを確認し、**詳細情報** → **実行**を選択してください。SmartScreenをシステム全体でオフにしないでください。

### Linux

AppImageの場合：

```sh
chmod +x oh-my-md_*.AppImage
./oh-my-md_*.AppImage
```

Debian/Ubuntuの場合：

```sh
sudo apt install ./oh-my-md_*.deb
```

WebKitやデスクトップ関連ライブラリの不足が報告された場合は、[Tauri Linux前提条件](https://v2.tauri.app/start/prerequisites/#linux)に記載されているディストリビューションのパッケージをインストールしてください。

### 自動アップデート

アップデーター対応リリース（`0.1.0`以降）では、Tauriアップデーターによるインプレース更新が可能です。アプリは安定チャネルを確認し、同梱のminisign公開鍵で各ダウンロードを検証したうえで、ユーザーによる2回の明示的な確認（ダウンロード確認、次に再起動確認）を経て初めてインストールします。更新が静かに自動ダウンロードされることはありません。

| パッケージ | アプリ内自動インストール |
| --- | --- |
| macOSアプリ（DMGから導入） | ✅ |
| Windows NSIS（`-setup.exe`） | ✅ |
| Linux AppImage | ✅ |
| Linux deb | — ¹ |

¹ debパッケージは更新を確認しますが、手動インストール用に公式GitHub Releaseページを開きます。debインストールがアップデーターで直接置き換えられることはありません。従来のMSIインストールも同様の動作となり、ダウンロードボタンは対象バージョンの`-setup.exe`へ直接リンクします。一度実行するとNSIS版へ移行できます（上の注記を参照）。

- **`0.0.1`からアップグレードする場合：** 初期リリースビルドは自己更新に対応していません。アップデーター対応リリース（`0.1.0`以降）を一度手動でインストールすると、それ以降はアプリ内から上位バージョンへ更新できます。
- **アップデーターの信頼性とパッケージ署名の違い：** 上記インストーラーパッケージ自体は未署名ですが（上の警告を参照）、アップデーター自体は信頼性を担保しています。すべてのアップデートバンドルはプロジェクトのminisign鍵で署名されており、アプリは内蔵公開鍵で署名を検証します。署名検証に失敗するとインストールを中止して公式GitHub Releaseを案内し、未検証のURLへフォールバックすることはありません。

## ソースからビルド

[pnpm](https://pnpm.io/)（またはCorepack）、[Rustツールチェーン](https://rustup.rs/)、およびお使いのOS向けの[Tauri前提条件](https://v2.tauri.app/start/prerequisites/)が必要です。macOSではXcode Command Line Tools、LinuxではWebKitGTK開発ライブラリ、WindowsではMicrosoft Visual Studio C++ Build Toolsが必要です。

```sh
git clone https://github.com/Zuixi/oh-my-md.git
cd oh-my-md
pnpm install
pnpm dev        # アプリを起動
```

現在のホストOS向けにネイティブパッケージをビルドするには`pnpm --filter @omd/desktop tauri build`を実行します。

## キーボードショートカット

書式設定は慣れ親しんだキー（`⌘B`、`⌘I`、`⌘1`–`⌘6` など）に割り当てられており、すべてのコマンドはコマンドパレット（`⇧⌘P`）から検索・実行できるため暗記する必要はありません。詳細は[キーボードショートカット一覧（英語）](./docs/guides/keyboard-shortcuts-en.md)を参照してください。WindowsとLinuxでは対応するCtrlベースのショートカットを使用します。

## ドキュメント

- [キーボードショートカットガイド（英語）](./docs/guides/keyboard-shortcuts-en.md)（[简体中文](./docs/guides/keyboard-shortcuts.md)）
- [ログとトラブルシューティング（英語）](./docs/guides/troubleshooting-en.md)（[简体中文](./docs/guides/troubleshooting.md)）
- [Windowsインストーラーポリシー（NSIS / MSI）](./docs/guides/windows-installer.md)
- [セキュリティとプライバシーポリシー](./SECURITY.md)
- [コントリビューションガイド](./CONTRIBUTING.md) · [行動規範](./CODE_OF_CONDUCT.md) · [アーキテクチャ / エージェントガイド（`AGENTS.md`）](./AGENTS.md)

## ロードマップ

- [ ] macOSおよびWindows向けコード署名済みパッケージ（Apple Developer / Windows Authenticodeアカウント準備中）
- [x] 自動アップデート — minisign検証付きTauriアップデーターとして対応リリース（`0.1.0+`）で提供済み
- [ ] ブロック単位のAIアクション（推敲 / 続きを書く / 翻訳）— OpenAI互換APIおよびローカルOllama対応
- [ ] プラグインアーキテクチャ — 設計上の基盤はすでに確保済み

## よくある質問

- **本当に無料ですか？** はい。Apache-2.0ライセンスで、アカウント登録や機能制限はありません。
- **データはどこに保存されますか？** ディスク上の通常の`.md`ファイルです。どこにもアップロードされることはありません。
- **WindowsやLinuxでも使えますか？** 3つのプラットフォームすべてに対応しています。上のダウンロード表をご覧ください。
- **既存のノートを開けますか？** Markdownであれば開けます。CommonMark + GFMに加え、`==ハイライト==`、脚注、KaTeX数式、Mermaid図などの一般的な拡張記法に対応しています。
- **AI機能はありますか？** 設計済みですがまだリリースされていません。詳しくは[ロードマップ](#ロードマップ)をご覧ください。

## コントリビューション

Issueやプルリクエストを歓迎します。開発環境のセットアップ、ドメイン別テストマトリクス、コミット規約については[CONTRIBUTING.md](./CONTRIBUTING.md)をご覧ください。PRを開く前に`pnpm verify`が通ることを確認してください。バグ報告には専用の[Issueフォーム](./.github/ISSUE_TEMPLATE/bug_report.yml)を用意しています。すべての参加者は[行動規範](./CODE_OF_CONDUCT.md)に従います。

## 謝辞

優れたオープンソースプロジェクトの上に成り立っています：[CodeMirror 6](https://codemirror.net/)・[Lezer](https://lezer.codemirror.net/)、[Tauri](https://tauri.app/)、[KaTeX](https://katex.org/)、[Mermaid](https://mermaid.js.org/)、[Shiki](https://shiki.style/)、[React](https://react.dev/)、[Vite](https://vite.dev/)。Typoraのインタラクションデザインも継続的なインスピレーション源です。

## ライセンス

[Apache-2.0](./LICENSE) © 2026 [Qing Zee](https://github.com/Zuixi) and the oh-my-md contributors
