# Poly

多語言 syntax highlighting；存檔即時 lint／format，背後是 `poly lsp` daemon；加上沒有 CI 對應物的
編輯器便利功能。編輯器與 CI 跑的是同一個 binary、同一份設定，所以本機存檔跟 pipeline 的結果一定一致。

編輯器便利功能不需要 daemon，binary 沒起來它們照樣能用。那些功能**預設全關**，一項一項在設定裡
打開——裝了不會讓你的編輯器多出任何你沒要的東西。

## 語法高亮

- **接管 49 個 VSCode 內建語言的文法，另加 49 個內建沒有的語言**：HCL／Terraform、nginx、zig、toml、
  go template、dotenv、protobuf、mermaid、svelte、graphql、jsonnet、just、nix、cabal、dune、ocaml、
  elixir、erlang、haskell、scala、caddyfile、systemd unit、apacheconf、ssh_config、jinja 家族、
  Solidity／Cairo／Vyper、DBML（含 snippets 與檔案圖示）、PlantUML（含 snippets），以及 csv／tsv 的
  rainbow 欄位上色。rust 改用 dustypomerleau/rust-syntax，scope 比內建細。
- 輸出標準 TextMate scope，任何 color theme 直接生效，不自帶配色；改某個 scope 的顏色用下面的
  `poly.syntaxColors` 與 `Poly: Set Syntax Color`。
- 文法一律以 pinned commit 從上游 repo／marketplace VSIX 同步，不手改；授權與各文法釘住的
  commit 在 THIRD-PARTY-NOTICES-grammars.md。
- **沒有「只關掉某一份文法」的開關**：VSCode 的文法是靜態註冊的，沒有任何 contribution point
  能在執行期停用其中一份。

## 格式化與 lint

- **Format**：Format Document／`editor.formatOnSave`，加上批次命令 Format
  File／Folder／Workspace／Git Repo／Git Changed Files。**Format Selection** 只交回落在選取
  範圍內的變更。專案有 `.editorconfig` 就直接沿用縮排、行寬、行尾空白與檔尾換行，包括
  poly 不格式化的檔案（`.ini`、Makefile……）。
- **`Poly: Format Document`**（`shift+alt+f`，Linux `ctrl+shift+i`）：格式化目前的檔案，
  **任何開關都擋不住**——Format 開關與 `poly.format.enabled` 都不算數。formatter 跟內建
  Format Document 挑的是同一個（這個語言的預設 formatter）。這組按鍵本來就是 Format Document
  的，poly 接手只為了讓開關擋不到它。
- **Lint**：存檔即時 diagnostics 進 Problems panel；`Poly: Lint (poly check)` 在終端跑完整
  CLI。內嵌 ruff、selene、sqruff，其餘（shellcheck、actionlint、hadolint……）先用 PATH 上的
  （主版號跟 poly 釘的相同即可），沒有才受管下載並以 sha256 驗證；專案自己的 biome／eslint 優先。
  - **三個工具讀不了單一 buffer**，所以跑的是整個範圍：golangci-lint 一個 Go module、
    cargo clippy 一個 workspace、tflint 一個目錄。它們比單檔 linter 慢，答案是存檔後幾秒才到。
- **`Poly: Analyze Dead Code`**：Go／TypeScript／JavaScript／Python 的整體可達性分析，
  工具各自來自該語言的 toolchain（deadcode／knip／vulture），poly 不代裝。範圍是專案不是檔案。
- **`Poly: Minify`**：把當前 buffer 壓成一行，涵蓋 JSON／JSONC、CSS、HTML、XML、
  JavaScript／TypeScript。只移除空白與註解，不改名、不折常數、不刪分支。唯一例外是 CSS：
  壓縮印表機同時會把值寫成最短等價形式（`blue` → `#00f`）。YAML／TOML 不處理（換行有意義）。
  刻意不進 format-on-save——它是格式化的反向。
- **狀態列的 Format／Lint 兩個總開關**：關掉的不只 poly，是整個編輯器。
  - **Format**（`Poly: Toggle Formatting`）：存檔／打字／貼上時格式化、存檔時的 code action
    （organizeImports 之類）、行尾空白與結尾換行、poly 自己的所有改寫，**包括其他 extension
    自帶的各語言預設**——golang.go 的 `[go]` 存檔格式化、Pylance 的 `[python]` 打字格式化，
    只改全域設定的開關擋不到這些。
  - **Lint**（`Poly: Toggle Linting`）：poly 的 lint 與 Unicode 高亮，加上已安裝的 ruff、Go 存檔時的
    lint／vet、rust-analyzer 存檔時的 check、Code Spell Checker、autocorrect、ESLint、
    ShellCheck、Stylelint、Pylint、Flake8。編譯與型別錯誤不是 lint，照常顯示。
  - 再按一次，每一項**還原成原本的樣子**；關著的時候你自己改過的設定不會被蓋掉。只寫使用者
    設定，不動專案的 `.vscode/settings.json`——那裡若還開著什麼，開關的提示會列出來。
  - 從命令面板跑內建的 Format Document 時，其他 extension 的 formatter 照樣有效（那是你要求
    的）；poly 自己的要用上面的 `Poly: Format Document`。markdownlint 與 gremlins 沒有關閉的
    設定，關不到。
- **規則說明**：SQL 的波浪線上 hover 會顯示 sqruff 該條規則的全文（編在 binary 裡，離線可讀）；
  其他工具走規則代碼上的超連結。
- **Protobuf**（`.proto`）由 buf 處理，格式化免設定。**lint 只在有 `buf.yaml` 的 module 裡跑**，
  否則會大聲跳過。
- **Jupyter notebook**（`.ipynb`）由內嵌的 ruff 整份處理，outputs 與 markdown cell 原樣保留。
  VSCode 的 notebook editor 不走 LSP 文字文件，所以要用批次命令或 `poly fmt`。
- **PowerShell 與批次檔**（`.ps1`／`.psm1`／`.psd1`、`.bat`／`.cmd`）由 poly 自己的格式器處理：
  只調整縮排、行尾空白與連續空行，行內的空格與大括號位置照你寫的。here-string、跨行字串、
  `^` 續行原樣保留；批次檔的行尾空白不動（`set x=a ` 的空白是值的一部分）。
- 背景檢查 GitHub Releases，有新版就自己下載安裝，只問要不要重新載入視窗。

## 語言功能

poly 只處理格式化與 lint。hover、跳到定義、補全、rename 等語言功能交給各語言自己的
extension（Go、rust-analyzer、Python 等）。例外是幾個沒有 server 答得出的：GraphQL 與 nginx 的
outline 與引用、Makefile 與 shell 的 outline、引用與跳到定義，由 poly 按名字算；YAML 的 alias
（`*base`）跳到它的 anchor（`&base`）與 anchor 的引用，照 YAML 自己的規則算；JSON 與 YAML 的
`$ref`（OpenAPI、Swagger、JSON Schema）跳到它指的 key 或檔案，同檔的 `#/…` 與別的檔都跟，
網址不跟。

## 編輯器便利功能

### markdown

- **Enter 接續清單**：接出同一層的下一項，**有序清單號碼遞增**，任務項接出 `- [ ]`，
  **空的項目按 Enter 結束清單**（往外退一層）。markdown 家族與 yaml 都有。
- **Tab／Shift+Tab 調整清單層級**：游標在內容起點或更左邊時生效，一層是 `poly fmt` 正規化
  出來的那一欄（`- x` 是 2、`1. x` 是 3），不是 `editor.tabSize`。其餘情況原樣還給編輯器，
  包含 Copilot 的 inline suggestion。
- **`Toggle Bold`／`Toggle Italic`**：產生 `**bold**` 與 `_italic_`，也就是 `poly fmt`
  正規化出來的那兩種，不會被下一次存檔改掉。
- **`Insert Table of Contents`**：在游標處插入目錄，用註釋標記框住，再跑一次就地更新。
  錨點照 VSCode 自己的 slug 規則產生。
- **markdown preview 的 mermaid 圖表**（設定）：VSCode 1.135 起內建就有，屆時 poly 自動讓開。
- **markdown preview 的其他圖表**（設定）：fence 語言為 `nomnoml`、`flowchart`／`flow`、
  `sequence`、`vega`、`vega-lite`、`markmap`、`excalidraw`（scene 的 JSON），同 MarkNote。畫不出來時
  原始碼留著，錯誤訊息寫在下面。`plantuml`／`puml`／`uml` 見下面的 PlantUML。
- **GitHub 樣式的 preview**（設定）：Markdown Preview Github Styling 的樣式與三個設定，
  那個 extension 還裝著時 poly 讓開。

### DBML

- **`DBML to SQL`／`SQL to DBML`**：DBML 轉成 PostgreSQL／MySQL／SQL Server／Oracle 的
  SQL，或從 PostgreSQL／MySQL／SQL Server／Snowflake／Oracle 的 SQL 反推 DBML。轉的是
  編輯器裡的內容，未存檔的修改也算；語法錯誤會指出行與欄。

### 簡繁轉換

- **`簡體轉繁體`／`繁體轉簡體`**，以及各一個「含台灣用詞」的版本：有選取轉選取（每一段），沒有
  就轉整份，一次 undo 復原。OpenCC 的詞組字典；含台灣用詞的那一對會換用語（软件 ↔ 軟體），
  另一對只換字；繁體是台灣字形（裡、著）。取代 cipchk.zh-hans-tt-hant-vscode。

### AutoCorrect

取代 huacnlee.autocorrect，`poly.autocorrect.enabled` 打開才有，用的是它自己的 wasm 引擎：

- 中日韓文字與英數之間補空白、全半形標點、`.autocorrectrc` 裡的詞彙拼寫，開檔與打字時就標出來，
  每條一個 quick fix。
- 手動存檔時整份修正；自動存檔與「儲存但不格式化」不會。`AutoCorrect: Format Document` 手動跑。
- 讀 workspace 資料夾的 `.autocorrectrc` 與 `.autocorrectignore`（加上 `.gitignore`），改了立即
  生效，拿掉一條規則也是；multi-root 每個資料夾各自一份。
- 狀態列的 Lint／Format 開關連它一起關。那個 extension 還裝著時 poly 讓開，不重複報、不重複改。

### Error Lens

usernamehw.errorlens 的替代，`poly.errorLens.enabled` 打開才有。原始碼取自它（3.29.0），設定在
`poly.errorLens.*`，名稱同它的 `errorLens.*`。

- **行尾訊息**：每個問題的訊息寫在那一行的行尾，整行依嚴重度上色。訊息的範本、字型、對齊、外框，
  上色的範圍（整行、只有訊息、不上色），以及只標游標所在的那一行或最近的問題，都可設。
- **另外打開的**：gutter 圖示（多種樣式，可換成自己的圖）、狀態列的錯誤與警告計數、狀態列顯示最近的
  問題、問題上方的 CodeLens、hover 裡的複製與操作按鈕。
- **排除與改寫**：依來源、代碼、訊息或檔案排除問題，改寫訊息，改變特定問題的嚴重度或外觀；可延遲
  顯示，或只在存檔時更新。
- **`Error Lens: …` 命令**：切換全部或各嚴重度、切換行內訊息、選取／複製／排除問題、上網搜尋、找出
  linter 規則的設定處、加上停用此行規則的註解、把工作區加入／移出停用清單。關著時也能用。

和 usernamehw.errorlens 不同的地方：預設關閉；它的 `errorLens.experimental` 沒有作用，所以沒有搬過來。
兩者都裝著時，poly 整個讓出，命令也不放進命令面板；把它停用，poly 的就接手。

### PlantUML

jebbs.plantuml 的替代，命令、設定與匯出路徑都照它的（設定在 `poly.plantuml.*`，名稱同它的
`plantuml.*`）。

- **`Preview Current PlantUML Diagram`**（`alt+d`，PlantUML 檔）：游標所在的那張圖畫在旁邊，
  邊打邊更新，游標移到另一張圖就跟過去。縮放、拖曳、分頁、貼齊邊緣、複製成圖片，操作同它。
- **匯出**：`Export Current PlantUML Diagram`、`Export PlantUML Diagrams in This File`、
  `Export Workspace PlantUML Diagrams`（檔案總管的資料夾右鍵也有）。12 種格式，多頁的圖一頁一檔；
  檔名與 `out/` 底下的資料夾結構和它一樣，原本匯出的檔案會被原地覆寫，不會多出一份。
- **URL**：`Generate URL for Current PlantUML Diagram` 與整份檔案的版本，需要 `poly.plantuml.server`；
  本機 `!include` 的檔案會先展開再編碼，server 讀不到你的磁碟。
- **`Extract PlantUML Source from Image`**：從 PlantUML 匯出的 PNG 取回原始碼。
- **補全與參數提示**：PlantUML 的關鍵字與 skinparam（取自 jar 本身，再補上內建清單）、
  `!define` 巨集與它的參數、圖裡已經出現過的名字。
- **大綱**：每張圖一項，寫在 markdown、Java、Python 等檔的註解裡的也算。
- **檢查**：同名的圖是錯誤（匯出時後一張蓋掉前一張），沒命名的是警告
  （`poly.plantuml.lintDiagramNoName` 可關）。
- **markdown preview**（`poly.markdownDiagrams.enabled`）：fence 語言為 `plantuml`／`puml`／`uml`。有設
  `poly.plantuml.server` 時交給 server，否則在本機用 Java 畫——後者是 jebbs.plantuml 做不到的。

jar 由 poly 下載（MIT 版 PlantUML，版本釘在 poly 裡；`poly.tools` 寫 `"plantuml": "<jar 路徑>"`
可改指向別的 jar）。Java 要自己裝，不在 PATH 上就設 `poly.plantuml.java`；`poly.plantuml.render` 設成
`PlantUMLServer` 則完全不需要 Java。MIT 版不含 ditaa，要畫 ditaa 就把 `plantuml` 指向
GPL 版的 jar。jebbs.plantuml 還裝著時，補全、大綱、檢查與 markdown fence 交給它，`alt+d` 也讓給它。

### Excalidraw

pomdtr.excalidraw-editor 的替代：`.excalidraw`、`.excalidraw.json`、`.excalidraw.svg`、
`.excalidraw.png` 用 Excalidraw 開。編輯頁面由它的原始碼重新建置（Excalidraw 0.18.1），存出來的
檔案與它的相同；設定在 `poly.excalidraw.*`，名稱同它的 `excalidraw.*`。

- **存成圖片的圖**：`.excalidraw.svg`／`.excalidraw.png` 存的是圖片本身，scene 嵌在裡面：
  放進文件直接能看，再開還能編輯。`poly.excalidraw.image` 決定圖片的倍率、背景與深色。
- **標題列按鈕**：Excalidraw 裡可開原始檔（`.excalidraw`、`.excalidraw.svg`）或圖片
  （`.excalidraw.png`），文字編輯器裡的 scene 檔則可切回 Excalidraw；按住 `alt` 開在側邊。
  命令面板也有。
- **`New Excalidraw Scene`**：File > New File 裡也有。
- **元件庫**：預設存在 VSCode 裡，所有工作區共用；`poly.excalidraw.workspaceLibraryPath`
  指向工作區裡的檔案，就跟著專案走。libraries.excalidraw.com 的元件庫可以直接加進開著的編輯器。
- **主題與語言**：`poly.excalidraw.theme` 為 `light`、`dark`，或 `auto` 跟著 VSCode；
  `Excalidraw Color Theme` 邊選邊預覽。`poly.excalidraw.language` 不設就跟著 VSCode 的顯示語言。
- **git 比較**：舊版那一側唯讀。

介面與手寫字型打包在 extension 裡；中文用的 Xiaolai 與 Liberation Sans 要用到時才從 esm.sh
下載，同 pomdtr。和它不同的地方都是修掉它的 bug：`exportWithBackground` 關掉沒作用、日文／
韓文／捷克文的介面變英文、存檔沒等寫完就回報完成、revert 之後畫面還是舊的、未存檔的新圖在
VSCode 重開後變空白。pomdtr.excalidraw-editor 還裝著時，兩者都登記為預設編輯器，VSCode 會請你
選一個。

### Markdown 匯出

yzane.markdown-pdf 的替代：markdown 匯出成 PDF、HTML、PNG、JPEG。轉換的程式碼取自它（2.2.0），
匯出的檔案與它的相同；設定在 `poly.markdownPdf.*`，名稱同它的 `markdown-pdf.*`。

- **`Export Markdown (pdf)`**，以及 html、png、jpeg、全部四種各一個命令；
  `Export Markdown (settings.json)` 匯出 `poly.markdownPdf.type` 列的格式。markdown 檔的右鍵選單也有。
- **存檔時轉換**：`poly.markdownPdf.convertOnSave`，`convertOnSaveExclude` 以正規表示式排除檔名。
- **內容**：語法上色（highlight.js 的佈景主題任選）、KaTeX 數學式、PlantUML（交給
  `poly.markdownPdf.plantumlServer`）、mermaid（從 `poly.markdownPdf.mermaidServer` 載入）、`:::` 容器、
  任務清單、以 markdown-it-include 的語法引入別的檔，front matter 可覆寫其中幾項設定。原始 HTML 預設照 GitHub 的
  規則清掉危險標籤（`poly.markdownPdf.sanitize`）。
- **版面**：PDF 的紙張、方向、邊界、頁首頁尾 HTML、頁碼範圍與背景；PNG／JPEG 可只截一塊。

PDF、PNG、JPEG 由 Chrome 印出：`poly.markdownPdf.executablePath` 有設就用它，否則找已安裝的 Chrome
或 Edge。都沒有時，第一次匯出才下載 Chrome for Testing（約 180 MB），版本固定為 puppeteer 測過的那一版，
核對雜湊值後才解開；只有 macOS arm64 與 Windows x64 有。和 yzane.markdown-pdf 不同的地方：emoji
畫成字元，而不是它內附的 Apple 圖片，沒有對應字元的名稱（`:octocat:` 之類）照原樣留著；它下載的是當下
最新的 Chrome，而且一啟動就下載；存檔時轉換改了設定不必重開 VSCode，轉的是存檔的那個檔而不是畫面前面
那個；markdown 家族（prompt、instructions 等）也能匯出；資料夾名稱含 `.md` 時它寫不出檔。兩者都裝著時，
poly 的命令不放進右鍵選單。

### CodeSnap

adpyke.codesnap 的替代：選取的程式碼拍成一張 PNG，照 VSCode 的顏色與字型畫在 macOS 風格的視窗裡。
頁面取自它（1.3.4），拍出的圖與它的相同；設定在 `poly.codeSnap.*`，名稱同它的 `codesnap.*`。

- **`CodeSnap 📸`**：命令面板或編輯器的右鍵選單，頁面開在旁邊，選取改了頁面跟著換。
- **快門**：存成 PNG；`poly.codeSnap.shutterAction` 設成 `copy` 則複製到剪貼簿。在頁面裡按複製一律
  是複製圖片。
- **外觀**：背景色、陰影、留白、圓角、視窗按鈕與標題、行號（可照檔案裡的行數），圖片可只含視窗、
  背景透明。這些設定也能寫在語言區塊（如 `[python]`）裡。

頁面拿到上色的程式碼，靠的是 VSCode 的 Copy With Syntax Highlighting，所以頁面開著時，每次選取都會
蓋掉剪貼簿，和它一樣。和 adpyke.codesnap 不同的地方：取消存檔之後，下一次存檔仍從上一張圖的位置開始，
它則忘了那個位置；存檔失敗會顯示錯誤。兩者都裝著時，poly 的命令不放進右鍵選單。

### 貼上圖片

mushan.vscode-paste-image 的替代：剪貼簿裡的圖片存成 PNG 放在正在編輯的檔案旁邊，並插入指向它的連結。
讀剪貼簿的腳本取自它（1.0.4）；設定在 `poly.pasteImage.*`，名稱與預設值同它的 `pasteImage.*`。

- **`Paste Image`**（`cmd+alt+shift+i`／`ctrl+alt+shift+i`）：有選取文字就拿它當檔名並取代它，否則照
  `defaultName`（moment.js 的格式）以貼上的時間命名。markdown 家族插入 markdown 的圖片語法，AsciiDoc
  插入 `image::路徑[]`，其他檔案只插入路徑。同名的圖已經存在時先問要不要蓋掉。
- **位置與寫法**：`path` 是存放的資料夾，`basePath` 是插入的路徑從哪算起（留空插入絕對路徑），都可用
  `${currentFileDir}`、`${projectRoot}`、`${currentFileName}`、`${currentFileNameWithoutExt}`。路徑可加前後綴、
  編碼空格或整段 URL 編碼；`insertPattern` 自訂插入的整段文字；`showFilePathConfirmInputBox` 存檔前先問完整
  路徑或只問檔名。
- **讀剪貼簿**：macOS 用 osascript，Windows 用 PowerShell，Linux 要先裝 xclip。

和 mushan.vscode-paste-image 不同的地方：鍵換成 `cmd+alt+shift+i`，因為它的 `cmd+alt+v` 就是 Extract Variable
的鍵；唯讀的編輯器裡按了不作用；markdown 家族（prompt、instructions 等）也插入圖片語法，它只認 `markdown`；
`${projectRoot}` 是檔案所在的工作區資料夾，沒開資料夾時是檔案所在的資料夾，它則一律用第一個資料夾，沒開
資料夾時變成名為 `undefined` 的資料夾；檔名框裡填相對路徑時從檔案所在的資料夾算起；Windows 上蓋掉較大的
舊圖時不會留下舊檔的尾巴；圖寫不出來時會說，它則什麼都不做；訊息的措辭不同，並寫出 poly 的設定名稱。
兩者都裝著時各用各的鍵，都能用；別的擴充綁了 `cmd+alt+shift+i` 時 poly 讓出來。

### 資料預覽

RandomFractalsInc.vscode-data-preview 的替代：資料檔開成可排序、篩選、分組、樞紐的表格，也能換成圖表。頁面取自
它（2.3.0），表格與圖表是 Perspective 0.4，同它的；設定在 `poly.dataPreview.*`，名稱同它的 `data.preview.*`。

- **`Preview Data`**／**`Preview Data on Side`**：編輯器標題的按鈕、檔案總管與分頁的右鍵選單都有，命令面板也
  叫得到。讀得懂的格式：JSON（可有註解與尾逗號）、JSON Lines、JSON5、HJSON、YAML、CSV／TSV、Markdown 表格、
  properties／ini／env、Excel（xlsx、xlsb、xls、xlsm）、ODS、Arrow、Avro、Parquet。物件攤平成 key／value
  兩欄；一個檔有多張工作表或多個 Markdown 表格時，工具列可切換。存檔後預覽跟著重讀。
- **`Preview Remote Data`**：輸入 http(s) 網址預覽網路上的檔。
- **工具列**：篩選後的資料另存成 CSV、Markdown、JSON 家族、YAML、properties、Excel 或 Arrow；表格的欄位、
  排序與圖表存成 `.config`，之後再載入；也能開原始檔或另一個資料檔。
- **設定**：`theme` 選表格的配色（`dark`、`light`、較緊湊的 `dense.*`、`vaporwave`）；`create.json.files` 與
  `create.json.schema` 讓 Arrow、Avro、Parquet、Excel 檔預覽時在旁邊寫出 `.json` 與 `.schema.json`，已經存在的
  不覆蓋；`openSavedFileEditor` 決定另存後要不要開那個檔。

和 RandomFractalsInc.vscode-data-preview 不同的地方：不綁快捷鍵（它的 `ctrl+shift+r` 是 VSCode 的 Refactor）；
頁面不從網路載入任何東西；每個視窗第一個預覽的表格不再是空白的；`light` 與 `dense.light` 真的套上亮色，它要
的樣式表並不存在；改了主題，開著的預覽跟著換；物件裡的 `false`、`0` 與空字串照樣列出，它會漏掉；按鈕與選單只
出現在副檔名讀得懂的檔，它的樣式會把 `vite.config.ts`、`x.mdx` 也算進去；圖表只有 d3fc，Highcharts 不能商用
所以不附，`charts.plugin` 與 `log.level` 兩項設定沒有；頁面只能開預覽或檔案，不能叫任意命令；讀不了的二進位
檔會說，它則一聲不吭；不在網址旁寫檔。兩者都裝著時，poly 的按鈕、選單與命令讓出來。

### 工具箱

[transform](https://github.com/linzeyan/transform) 的工具，類似 DevToys：活動列上的工具箱列出轉換、編碼、產生器、檢視四組，
點一下在編輯器分頁裡開那個工具。分頁裡是 transform 網站的同一套頁面，配色跟著 VSCode 的主題，VSCode 是正體中文時
頁面也是；頁面與它的 wasm 隨擴充一起出貨，不連網路。設定是 `poly.toolbox.enabled`。

- **工具**：格式轉換（JSON、YAML、TOML、XML、JSON Schema、Go struct、GraphQL、Protobuf、TOON、MsgPack，另有
  CSV、Parquet、Avro、Arrow 資料檔互轉）、圖片轉換（也讀 SVG）、HTML ↔ Markdown、進位、單位、時間戳、IP、文字比對、
  顏色（各種 CSS 寫法、對比度與深淺色階）、cURL 轉成九種語言的程式碼；Base 編碼與解碼、
  雜湊、URL、JWT、bcrypt／Argon2、加解密（含後量子 ML-KEM 金鑰對）、憑證檢視；UUID／ULID、隨機字串、TOTP、SSH 金鑰（含後量子）、Cron 排程、QR Code 產生與讀取、ASCII 藝術字、
  User-Agent、SQL INSERT；正規表示式測試、JSON Path 查詢。命令面板的 **`Open Toolbox Tool`** 也能挑工具。
- 同一個工具再點一次會回到已開的分頁。頁面上的下載會跳出存檔對話框；重新載入視窗後，開著的工具分頁會還原。
- **`Open Selection In Toolbox`**（選取文字後的右鍵選單）：挑一個工具，在旁邊的分頁開啟，選取的文字已經填進去；
  格式轉換會照文件的語言選好來源格式。格式轉換、HTML ↔ Markdown、URL、ASCII 藝術字、cURL 轉程式碼的結果旁有
  **Replace Selection**，按下去把結果寫回原本的選取範圍；之後檔案改過的話，會請你重新選取。
- **`Transform Selection`**（選取文字後的右鍵選單）：把選取範圍就地編碼、解碼、雜湊、URL 編碼或解碼，或把時間戳、
  數字換成另一種寫法；多個游標一次處理。解碼只列出文字真的解得開的編碼；JWT 解開後另開一份 JSON。
- **`Convert Document To Another Format`**（JSON、YAML、TOML、XML、GraphQL、Protobuf 檔的右鍵選單）：整份文件或
  選取範圍轉成另一種格式，開成新的未存檔文件。
- **`Convert File To Another Format`**（檔案總管的右鍵選單）：CSV、TSV、JSON、Parquet、Avro、Arrow 檔互轉，PNG、
  JPEG、WebP 圖片轉成其他圖片格式（含 AVIF），寫在原檔旁邊，同名檔已存在時先問。
- **貼上為型別**（取代 quicktype.quicktype，引擎就是 quicktype）：剪貼簿裡是 JSON、YAML 或 TOML 的物件或陣列時，
  在 Go、TypeScript、Rust、Python、Java、Kotlin、C#、Swift、C++ 等檔裡照常 `cmd+v`，貼上後的小工具多出
  `Paste as Go Types`／`Paste as Go Code`（TypeScript 另有 Zod、Effect Schema）；預設仍是貼文字。
  JSON Schema 會被認出來、照 schema 產生。Go 不會貼出第二個 `package`，需要的 import 併進檔案原有的 import。
  命令面板的 **`Paste Clipboard as Types`**／**`Paste Clipboard as Code`** 在任何檔都能用，
  檔案的語言不在上面時從 quicktype 的 27 種輸出裡挑；VSCode 1.97 以前沒有貼上小工具，只有這兩個命令。
  quicktype 原本的 Paste TypeScript as Code 沒有接過來。

transform 網站上的 Browser Fingerprint 與 HTML / SVG Preview 不在工具箱裡：前者在這裡量到的是 VSCode 本身，後者的
沙箱在工具箱的分頁裡開不起來。

### Swagger 預覽

arjun.swagger-viewer 的替代：Swagger 2.0 與 OpenAPI 3.0／3.1 的 JSON、YAML 檔以 Swagger UI 預覽，邊打邊更新。
頁面取自它（3.2.0），Swagger UI 也是同一版（5.30.3）；設定在 `poly.swaggerViewer.*`，名稱同它的
`swaggerViewer.*`。

- **`Preview Swagger`**（`shift+alt+p`）：預覽開在第二欄。檔案總管裡 JSON、YAML 檔的右鍵選單也有。
- **`Preview Swagger from URL`**：輸入網址，抓下來預覽。
- **Swagger/OpenAPI Files**：檔案總管裡的清單，列出工作區裡的 spec（略過 `node_modules`），點一下就預覽。
- **檢查**：JSON 檔照 Swagger 2.0 或 OpenAPI 3.0 的 schema 標出錯誤；YAML 檔要另外裝 redhat.vscode-yaml。
  指不到東西的 `$ref`（`poly/openapi-unresolved-ref`）JSON、YAML 檔都標，同檔的 `#/…` 與別的檔都看。
- **伺服器**：預覽是本機 `defaultHost`、`defaultPort` 上的頁面（被占用就往後找），嵌在分頁裡；
  `previewInBrowser` 改在瀏覽器開。status bar 的 Swagger Viewer 關掉伺服器，已開的預覽照樣更新。

和 arjun.swagger-viewer 不同的地方：spec 裡引用別的檔的 `$ref` 會併進預覽，被引用的檔改了預覽也跟著變——
它宣稱支援，但每次都失敗，頁面拿到的是原文；預覽網址帶隨機 token，伺服器只給 Swagger UI 的檔，它的網址
是檔案路徑的雜湊，整個 `node_modules` 都拿得到；`defaultPort` 每次啟動伺服器時讀，它只在啟動時讀一次；
從檔案總管預覽 JSON 檔時照 JSON 解析，它當成 YAML。和它一樣的地方：OpenAPI 3.1 的 YAML 檔照 3.0 的
schema 檢查，頁面一律是亮色。兩者都裝著時，poly 讓出 `shift+alt+p`，右鍵選單與清單只留它的；JSON 檔的
schema 則兩邊都會套。

### Marp 投影片

marp-team.marp-vscode 的替代：front matter 寫了 `marp: true` 的 Markdown 以 Marp 投影片預覽與匯出。原始碼
取自它（3.6.1），Marp Core 與 Marp CLI 也是它鎖定的版本（4.4.0、4.5.0）；設定在 `poly.marp.*`，名稱同它的
`markdown.marp.*`。

- **預覽**：VSCode 內建的 Markdown 預覽直接畫成投影片：主題（default、gaia、uncover，以及 `themes` 設定的
  自訂主題）、分頁、頁首頁尾、背景圖、MathJax 或 KaTeX 數學式。沒有 `marp: true` 的 Markdown 照常預覽。
- **Directive**：front matter 與 HTML 註解裡的 directive 名稱加粗上色（global 的另加斜體，顏色是
  `poly.marpDirectiveKeyForeground`），滑鼠停上去有說明，打字時補全名稱與值（主題、尺寸、`paginate`、
  `math`、轉場）。
- **檢查**：沒有的主題與尺寸、重複的 global directive、已失效的 `$` 前綴、用圖片語法設顏色、用了數學式卻
  沒寫 `math` directive，多半附快速修正。
- **`Export Marp Slide Deck...`**：匯出 HTML、PDF、PPTX、PNG、JPEG（圖片只有第一張）或講者備忘稿文字檔，
  預設類型是 `exportType`。PDF 可加大綱與備忘稿註解，PPTX 可匯出成可編輯的（要另裝 LibreOffice）。
  瀏覽器用已安裝的 Chrome、Edge 或 Firefox。Copilot Chat 裡是 `#polyExportMarp` 工具。
- **`Toggle Marp for Current Markdown`**、**`New Untitled Marp Markdown`**（`File > New File` 裡的 Marp
  Markdown），以及編輯器標題列 Marp 按鈕開出的 `Show Marp Commands...`。

和 marp-team.marp-vscode 不同的地方：它舊版的 `enableHtml`、`chromePath` 不支援，改用 `html`、
`browserPath`；命令與 Copilot Chat 工具的名稱都帶 poly。不信任的工作區裡兩者都只停用匯出，它忽略工作區裡的
`html` 與 `themes` 設定，poly 忽略整個工作區的 `poly` 設定（見〈未信任的資料夾〉）；也沒有網頁版（vscode.dev）。和它一樣的地方：
投影片內容超出範圍的警告（`diagnostics.slideContentOverflow`）在目前的 VSCode 上兩者都不會出現，它借用的
預覽內部通道已經不在了。兩者都裝著時，poly 整個讓出，預覽、檢查與命令都只有它的。

### Git History

mhutchie.git-graph 的替代：所有分支、tag 與 stash 畫成一張圖，未提交的變更在最上面，在圖上看 commit、比較兩個
commit，並對分支、commit、tag、stash 與 remote 做 git 操作。功能照它（1.30.0）的行為做；圖的排列與畫法移植自
VSCode 自己的原始檔控制圖（Source Control Graph，MIT），顏色是它的 `scmGraph.*` 佈景主題色，可在
`workbench.colorCustomizations` 改。

- **`View Git History`**：status bar 左邊的 Git History、原始檔控制的標題列按鈕，或命令面板。開了多個
  repository 時，工具列可切換。
- **`View File History`／`View Folder History`**：檔案總管對檔案或資料夾按右鍵，或編輯器分頁的右鍵選單、
  命令面板（作用在目前的檔案與它所在的資料夾）。圖只留改過它的 commit，仍連成一張圖；展開的 commit、比較與未提交的變更只列它底下的
  檔案；stash 不顯示。工具列顯示目前的路徑，按 ✕ 回到整個 repository。需要 git。
- **Changes 分頁**：工具列的 `Graph`／`Changes` 切換。`Changes` 把目前路徑的歷史攤成一路往下捲的 patch，
  同 `git log -p -- <路徑>`（只看 HEAD；單一檔案跟著改名往前接），未提交的變更在最上面；每個 commit、
  每個檔案可收合，右邊的按鈕開 diff，一個檔案超過 500 行的部分要開 diff 看。`poly.gitHistory.diffViewer`
  可改用 difftastic（依語法並排比對，只改排版的不算變更）或 delta（照你 git config 的 delta 設定）畫每個
  檔案的 diff，兩者都要自己裝在擴充功能執行的機器上，沒裝時維持 git 的 diff 並註明原因。路徑旁的按鈕從 repository
  的檔案與資料夾挑一個；鏈結圖示的按鈕讓路徑跟著編輯器裡的檔案走（把面板拉到編輯器旁邊用），手動選了路徑就關掉。
  檔案總管的選取 VSCode 不讓 extension 讀，所以跟的是開著的檔案，資料夾要用右鍵或挑選。需要 git。
- **圖**：點一下 commit 在它下面展開作者、日期、父 commit、訊息與變更的檔案（樹狀或清單），點檔案開 diff；
  上下鍵換到相鄰的 commit，`Esc` 收起。按住 `cmd`／`ctrl` 再點另一個 commit 是比較兩者。分支標籤雙擊即簽出。
- **diff**：標題列的 ← →（`alt+shift+[`／`alt+shift+]`）照清單的順序換到同一個 commit 的上／下一個檔案，
  不必回到圖；`alt+[`／`alt+]` 是上／下一個差異，游標被捲出畫面時從畫面所在處接著找。唯讀的 diff 裡
  不必按修飾鍵：`[`／`]` 換檔案，`p`／`n` 換差異。
- **工具列**：只看某些分支、要不要顯示 remote 分支、搜尋（大小寫、正規表示式，`cmd+f`／`ctrl+f`）、擷取、
  管理 remote（新增、編輯、刪除、擷取並 prune），以及選項：tag、stash、未提交的變更要不要顯示，只沿第一個
  父 commit，排序照 commit 日期、作者日期或拓撲。選項按 repository 記住。`cmd+r` 重新整理，`cmd+h` 捲到
  HEAD，`cmd+s` 依序捲到每個 stash（Windows、Linux 是 `ctrl`）。
- **右鍵選單**：commit、分支、remote 分支、tag、stash、未提交的變更、變更的檔案各有自己的選單——簽出、建立
  分支或 tag、merge、rebase、cherry-pick、revert、reset、push、刪除、封存、套用或捨棄 stash、複製名稱與雜湊
  等；欄位標題的右鍵選單切換日期、作者、commit 三欄。會改動 repository 的操作先問選項（例如 merge 要不要
  `--no-ff`、push 要不要 force with lease）。Create Pull Request 支援 GitHub、GitLab 與 Bitbucket。
- **沒有 git 時**（沒裝、找不到，或 `git.enabled` 關掉）：poly 自己讀 repository（`poly git`，內建
  gitoxide），圖、commit 細節、比較、diff、tag 與複製照常，頂端提示目前唯讀。簽出、merge、push、封存、
  diff 工具等需要 git 的操作不出現在選單與工具列；裝好 git（或設定 `git.path`）重新載入視窗即恢復。
  repository 從工作區資料夾與其下一層找，檔案有變動就重新整理。

和 mhutchie.git-graph 不同的地方：對話框是 VSCode 的輸入框與清單，右鍵選單是 VSCode 的選單，顏色跟著佈景
主題；沒有它的 `git-graph.*` 設定，看法都在工具列上改。沒有的功能：頭像、code review 模式、issue 連結、自訂
pull request 網站、編輯使用者資訊、匯出 repository 設定；重新載入視窗後 Git History 分頁不會留著。兩者都裝著
時，poly 讓出 status bar 與原始檔控制的按鈕，命令面板裡兩邊的命令各用各的名稱。

### Code Runner

formulahendry.code-runner 的替代：一鍵執行目前的檔案或選取的程式碼，結果在輸出面板的 Code Runner。原始碼取自
它（0.12.2）；`poly.codeRunner.enabled` 打開，其餘設定在 `poly.codeRunner.*`，名稱與預設值同它的 `code-runner.*`
（三個語言的命令除外，見下）。

- **`Run Code`**（`ctrl+alt+n`）：有選取就只執行選取的部分（寫進檔案旁的暫存檔再執行），否則執行整個檔案。
  編輯器標題的 ▶ 按鈕、編輯器與檔案總管的右鍵選單都有。
- **`Run Custom Command`**（`ctrl+alt+k`）：執行 `customCommand`。
- **`Run By Language`**（`ctrl+alt+j`）：先挑語言，把目前的內容當成那個語言執行。
- **`Stop Code Run`**（`ctrl+alt+m`）：停止執行中的程式；執行中時編輯器標題與輸出面板的右鍵選單也有。
- **用什麼命令執行**：依序看檔案第一行的 shebang（`respectShebang`）、`executorMapByGlob`（比對檔名）、
  `executorMap`（語言）、`executorMapByFileExtension`（副檔名），都沒有就用 `defaultLanguage` 那一項。命令裡可寫
  `$dir`、`$fileName`、`$fileNameWithoutExt`、`$fullFileName`、`$workspaceRoot`、`$pythonPath` 等代換；一個都沒
  寫時，檔案路徑接在最後。
- **在哪執行**：預設在輸出面板；`runInTerminal` 改在名為 Code Runner 的終端機，程式要讀鍵盤輸入時需要它。
  `cwd`、`fileDirectoryAsCwd` 決定工作目錄，`saveFileBeforeRun`、`saveAllFilesBeforeRun` 決定執行前要不要存檔，
  `clearPreviousOutput`、`showExecutionMessage`、`preserveFocus` 調整輸出面板。

和 formulahendry.code-runner 不同的地方：預設關著，打開後命令、選單與鍵才出現；三個語言的預設命令不同——Go 是
`cd $dir && go run .`，執行整個 package 而不是單一檔案；Rust 是 `cd $dir && cargo run`，看得到 crate 的依賴，
沒有 `Cargo.toml` 的單一 `.rs` 檔要在 `executorMap` 改回它的 `rustc` 那一行；Python 是 `$pythonPath -u
$fullFileName`，用 Python extension 選的直譯器，沒有時用 `python3`（Windows 是 `python`），它用的 `python`
在 macOS 上沒有。Go 與 Rust 這樣改了之後不能只執行選取的部分，要的話在 `executorMapByGlob` 給
`tempCodeRunnerFile.go`、`tempCodeRunnerFile.rs` 設它原本的命令。輸出面板與終端機叫 Code Runner，不是 Code；Windows、Linux 上 `ctrl+alt+m` 也是 Minify 的鍵，
只在有程式執行時才是停止；關掉別的終端機不會讓下一次執行另開一個 Code Runner 終端機；不送使用統計，沒有
`enableAppInsights`。formulahendry.code-runner 還裝著時 poly 讓開，命令、選單與鍵都只有它的；`run` CodeLens
照常可用。

### 導航與 CodeLens

- **`Copy Path with Line Numbers`**：複製 `路徑:行號`，多行選取是 `路徑:42-51`。就是 `rg`
  印的、CI annotation 連過去的、終端機點得動的那個形狀。
- **引用與實作 CodeLens**（設定）：每個宣告一行 `11 refs`；interface 多一顆 `3 impls`，
  具體型別有滿足 interface 才多一顆 `1 interface`，方法寫在型別外面的語言（Go）再多一顆
  `4 methods`。Markdown 有人連結的標題也有一行，數的是整個 workspace 連到它的 `#錨點` 連結。
  YAML 的 anchor（`&base`）也有，數的是同一份文件裡用到它的 alias（`*base`）。
  數字全部來自該語言已註冊的 provider，poly 只數與畫。Go 的測試函式和 `package main`
  的 `func main` 沒有這一行：go 工具照名字執行它、沒有人引用它，那裡永遠是 `no refs`；同一個
  檔案裡的 helper 照樣有。
  - `N refs`、`N impls`、`N methods` 點下去都一樣：只有一筆就直接跳過去，多筆開檔案總管裡的
    **References** 面板。那是 poly 自己的樹，
    每一列除了原始碼還帶**行號**與**它落在哪個符號裡**（`method Handle`、`func main`）——
    內建的 `references-view` 兩欄都沒有，而別人的樹加不了欄位。
  - **數字會留到下次**：存在 `$XDG_CACHE_HOME/poly/refs/`（沒設就是 `~/.cache/poly/refs/`），
    一個專案一個小 JSON 檔。重開視窗時先畫上次的數字，同時在背景重新問 language server，
    數字變了就更新，所以專案在視窗關著時改過也會被更正。已刪除的檔案與宣告會順手清掉，
    一個月沒開的專案整個檔案刪除。
- **`run | debug` CodeLens**（設定）：程式進入點上方一行；Go 只有 `package main` 的 `func main` 算。`run` 存檔後像 Code Runner 的
  `Run Code` 那樣執行整個檔案，命令來自 `poly.codeRunner.*`（go → `go run .`、rust →
  `cargo run`、python → 選定的直譯器、shell → shebang 指定的直譯器），結果在輸出面板的
  Code Runner，`poly.codeRunner.runInTerminal` 打開則在終端機；不經過 debugger。那些設定
  有這個檔的命令就有 `run`，`poly.codeRunner.enabled` 關著也一樣。poly 沒有 debugger，
  `debug` 交給你已經裝的 debug extension。
- **Go 測試的 CodeLens**：裝了 golang.go 時由 poly 畫 golang.go 那一整組（`run package tests |
  run file tests`、每個測試與 `t.Run` 上方的 `run test | debug test`），命令一樣是 golang.go 的，
  但只畫在 `go test` 真的會跑的函式上：頂層的 `Test`／`Benchmark`／`Fuzz` 函式要剛好一個
  `*testing.T`／`*testing.B`／`*testing.F` 參數、沒有回傳值，`Example` 不收參數也不回傳。
  poly 把 golang.go 的 `go.enableCodeLens.runtest` 預設改成 `false`，所以只有一組；你把它設回
  `true` 就換 golang.go 自己畫（只看名字），poly 讓開。
- **protobuf → 生成的 Go**（設定）：`.proto` 的 `message`／`enum` 上方 `go type`，
  `service` 上方 `go server`／`go client`，`rpc` 上方 `N impls`。點下去跟引用 lens 一樣：
  一筆直接跳、多筆開 **References** 面板，編輯器停在 `.proto` 上。認 protoc-gen-go 與
  protoc-gen-go-grpc 的命名規則；生成檔不在 workspace 裡就不畫。
- **跨檔案 next／previous change**：跳到上／下一個有改動的檔案並落在改動上。內建的只到
  「同一個檔案裡的下一處」。`Revert Selected Changes and Save` 還原游標所在的 hunk 並存檔。

### 編輯

- **Postfix completion**（設定）：`err.if` 展開成 `if err != nil { }`（Go）、`if (err) { }`
  （TS）、`if err:`（Python）。go／rust／swift／ts／js／python／lua／c／cpp 都有。這是文字
  重排不是分析，排在 language server 的答案後面。
- **`Extract Variable`／`Inline Variable`**：每個語言都通用——問的是 LSP 標準的
  `refactor.extract`／`refactor.inline` kind，做事的是該語言的 server。內建的
  `editor.action.refactor` 開的是選單，而選單裡那一項每個 server 講法都不同，快捷鍵綁不到。
- **`Move to New File`／`Change Signature`／`Implement Interface`**：同一個形狀再三個，
  從命令面板叫。Change Signature 游標要在參數上；Implement Interface 要先有一個編不過的
  斷言（Go 是 `var _ Shape = Triangle{}`）。

### 檢視

- **縮排上色**（設定）：每層縮排的空白塗底色，四色循環，**填不滿一層的空白另外標色**。
  內建的 indent guides 回答「block 從哪開始」，上色回答「我在第幾層」。
- **Gutter 圖片預覽**（設定）：某行提到的圖檔存在就在 gutter 放縮圖。
- **Unicode 高亮**（設定）：gremlins 的替代。不可見字元、雙向控制字元、不是 U+0020 的空白、
  en dash 與彎引號這類冒充 ASCII 的字元，**所有檔案都標、邊打邊標**：gutter 記號、捲軸刻度、
  字元本身加底色（沒有寬度的加框），行尾寫出字元名稱（同一行重複的只寫一次），hover 說明
  為什麼標它。等級照 gremlins（error／warning／info），顏色是 `poly.unicodeError`／
  `poly.unicodeWarning`／`poly.unicodeInfo` 三個佈景主題色，在 `workbench.colorCustomizations`
  改。em dash 不標。
  - Problems 裡的同一批字元是 lint 規則 `poly/unicode-*`，存檔時才跑；`poly: ignore` 與
    `poly.toml` 管那邊，管不到高亮。
- **TODOs 檢視**（設定）：檔案總管多一個面板，列出整個 workspace 的 `TODO`／`FIXME`／
  `HACK`／`XXX`／`BUG`。只在面板顯示時才掃描，排除規則沿用 `files.exclude`／`search.exclude`。
- **語法顏色**（設定 `poly.syntaxColors`）：settings.json 的 `poly` 區塊裡一張 scope → 顏色的表，例如 `comment` →
  `#6A9955 italic`；刪掉一項就回到 theme 的顏色。poly 把它複製進
  `editor.tokenColorCustomizations`（主題只讀那裡），成為名為 `poly.syntaxColors` 的 rule，
  你自己寫的 rule 與各 theme 專屬的設定原樣保留。有 semantic tokens 的語言要另改
  `editor.semanticTokenColorCustomizations`。
- **`Set Syntax Color`**：從目前這個檔的文法的全部 scope 挑一個，輸入 `#C586C0` 或
  `#C586C0 italic`，寫進 `poly.syntaxColors`；留空刪掉那一項。讀不到文法時（遠端視窗）改成直接輸入 scope。
- **`Syntax Colors for This Language`**：同一份 scope 清單整份列出，做成可以直接複製的
  `poly.syntaxColors` 片段。顏色欄位是 `#RRGGBB` 佔位字串，所以整份貼上去不會改變任何顏色。

## 快捷鍵

| 命令                               | mac               | Windows／Linux                      | 何時生效            |
| ---------------------------------- | ----------------- | ----------------------------------- | ------------------- |
| `Poly: Format Document`            | `shift+alt+f`     | `shift+alt+f`／Linux `ctrl+shift+i` | 有 formatter 的檔案 |
| `Poly: Minify`                     | `cmd+alt+m`       | `ctrl+alt+m`                        | 能 minify 的語言    |
| `Toggle Bold`                      | `cmd+b`           | `ctrl+b`                            | markdown 家族       |
| `Toggle Italic`                    | `cmd+i`           | `ctrl+i`                            | markdown 家族       |
| `Continue List`                    | `enter`           | `enter`                             | markdown 家族、yaml |
| `Indent List Item`                 | `tab`             | `tab`                               | markdown 家族       |
| `Outdent List Item`                | `shift+tab`       | `shift+tab`                         | markdown 家族       |
| `Extract Variable`                 | `cmd+alt+v`       | `ctrl+alt+v`                        | 編輯器有焦點        |
| `Inline Variable`                  | `cmd+alt+shift+v` | `ctrl+alt+shift+v`                  | 編輯器有焦點        |
| `Go to Next Change`                | `alt+]`           | `alt+]`                             | 編輯器有焦點        |
| `Go to Previous Change`            | `alt+[`           | `alt+[`                             | 編輯器有焦點        |
| `Go to Next Changed File`          | `alt+shift+]`     | `alt+shift+]`                       | 有 git、Git History |
| `Go to Previous Changed File`      | `alt+shift+[`     | `alt+shift+[`                       | 有 git、Git History |
| `Revert Selected Changes and Save` | `alt+q`           | `alt+q`                             | 有 git、檔案        |
| `Run Code`                         | `ctrl+alt+n`      | `ctrl+alt+n`                        | 開了 Code Runner    |
| `Run Custom Command`               | `ctrl+alt+k`      | `ctrl+alt+k`                        | 開了 Code Runner    |
| `Run By Language`                  | `ctrl+alt+j`      | `ctrl+alt+j`                        | 開了 Code Runner    |
| `Stop Code Run`                    | `ctrl+alt+m`      | `ctrl+alt+m`                        | 開了且有程式在執行  |

`Extract Variable`、`Inline Variable`、上／下一個變更檔與 `Revert Selected Changes and Save`
的鍵若已被你裝的別的擴充綁走（例如 mushan.vscode-paste-image 的 `cmd+alt+v`、quicktype 的
`cmd+alt+shift+v`、Rewrap 的 `alt+q`），poly 會讓出來，poly-editor 輸出面板記一行讓給了誰；
命令面板照樣叫得到。要搶回來，在 `keybindings.json` 綁對應的 `poly.*` 命令。只有 web 版
（沒有桌面版程式）的擴充 poly 看不到，照樣會被蓋過。

其餘命令沒有預設快捷鍵，從命令面板叫，或自己在 `keybindings.json` 綁：
`poly.formatFile`／`formatPath`／`formatWorkspace`／`formatGitRepo`／`formatGitChanged`、
`poly.lintPath`、`poly.analyzeDeadCode`、`poly.toggleFormat`、`poly.toggleLint`、`poly.createGoWork`、
`poly.checkForUpdates`、`poly.showOutput`、`poly.copyPathWithLine`、`poly.insertTableOfContents`、
`poly.runFile`、`poly.moveToNewFile`、`poly.changeSignature`、`poly.implementInterface`、
`poly.syntaxColors`、`poly.setSyntaxColor`、`poly.refreshTodos`、`poly.toTraditionalChinese`／
`toSimplifiedChinese`／`toTraditionalChineseTaiwan`／`toSimplifiedChineseTaiwan`、`poly.autocorrectDocument`，
以及 Error Lens 的 `poly.errorLens.*`。

## 設定

設定全部在一個 `poly` 物件裡，啟用時寫進使用者的 settings.json：每一項上面的註解寫用途、可選的值與
預設值，沒設的是註解掉的預設值，取消註解再改值就生效；設過的值重寫時原樣保留。下表的
`poly.format.enabled` 指的是 `"poly": { "format": { "enabled": … } }`。

| 設定                               | 預設      | 作用                                                                                  |
| ---------------------------------- | --------- | ------------------------------------------------------------------------------------- |
| `poly.serverPath`                  | `""`      | 改用指定路徑的 poly binary，空字串是用內附的那支                                      |
| `poly.tools`                       | `{}`      | 外部工具的版本、路徑或 `"off"`，同 `poly.toml` 的 `[tools]`，同名時以這裡為準         |
| `poly.lintOnSave`                  | `true`    | 開檔與存檔時跑 lint，改了立即生效；Lint 開關也寫這一項                                |
| `poly.format.enabled`              | `true`    | 關掉後 poly 的改寫都不動作（`Poly: Format Document` 除外）；Format 開關也寫它         |
| `poly.deadCodeCodeLens.enabled`    | `false`   | 每個 Go／TS／JS／Python 檔第一行上方一條 `analyze dead code`                          |
| `poly.updateCheck.enabled`         | `true`    | 背景檢查新版，有就直接安裝                                                            |
| `poly.updateCheck.intervalDays`    | `7`       | 檢查間隔，`0` 是每次啟動都查                                                          |
| `poly.gitHistory.diffViewer`       | `builtin` | Git History 的 Changes 分頁用哪個 diff：`builtin`、`difftastic`（difft）或 `delta`    |
| `poly.indentTint.enabled`          | `false`   | 縮排上色                                                                              |
| `poly.imagePreview.enabled`        | `false`   | gutter 圖片縮圖                                                                       |
| `poly.unicodeHighlight.enabled`    | `false`   | 不可見與冒充 ASCII 的字元（gremlins 的替代）                                          |
| `poly.referencesCodeLens.enabled`  | `false`   | `N refs`／`N impls`／`N methods`                                                      |
| `poly.protobufCodeLens.enabled`    | `false`   | `.proto` → 生成的 Go                                                                  |
| `poly.runCodeLens.enabled`         | `false`   | `run \| debug`                                                                        |
| `poly.markdownMermaid.enabled`     | `false`   | preview 裡畫 mermaid                                                                  |
| `poly.markdownDiagrams.enabled`    | `false`   | preview 裡畫 nomnoml／flowchart／sequence／vega／markmap／excalidraw／plantuml        |
| `poly.markdownGithubStyle.enabled` | `false`   | preview 套 GitHub 樣式；`.colorTheme`／`.lightTheme`／`.darkTheme` 選配色             |
| `poly.postfixCompletion.enabled`   | `false`   | `.if`／`.for` 之類的展開                                                              |
| `poly.todo.enabled`                | `false`   | 檔案總管的 TODOs 面板                                                                 |
| `poly.todo.tags`                   | 五個標籤  | TODOs 面板找哪些字                                                                    |
| `poly.syntaxColors`                | `{}`      | scope → 顏色與樣式，蓋過 theme；只能設在使用者層級                                    |
| `poly.autocorrect.enabled`         | `false`   | AutoCorrect（huacnlee.autocorrect 的替代）                                            |
| `poly.autocorrect.enableLint`      | `true`    | AutoCorrect 的問題列進 Problems                                                       |
| `poly.autocorrect.formatOnSave`    | `true`    | 手動存檔時 AutoCorrect 整份修正                                                       |
| `poly.errorLens.enabled`           | `false`   | Error Lens（usernamehw.errorlens 的替代）                                             |
| `poly.errorLens.*`                 | 同它的    | 訊息的樣式、gutter 圖示、狀態列、CodeLens、排除與延遲，75 項，見上面的 Error Lens     |
| `poly.plantuml.*`                  | 同 jebbs  | PlantUML 的 Java、匯出、預覽、server 與檢查，20 項，見上面的 PlantUML                 |
| `poly.excalidraw.*`                | 同 pomdtr | Excalidraw 的主題、語言、元件庫與圖片，4 項，見上面的 Excalidraw                      |
| `poly.markdownPdf.*`               | 同 yzane  | 匯出的格式、位置、樣式、Chrome、PDF 版面與圖片範圍，43 項，見上面的 Markdown 匯出     |
| `poly.codeSnap.*`                  | 同 adpyke | 截圖的背景、陰影、視窗樣式、行號與快門動作，11 項，見上面的 CodeSnap                  |
| `poly.pasteImage.*`                | 同 mushan | 圖片存放的資料夾與檔名、插入的路徑與寫法、存檔前的檔名框，12 項，見上面的貼上圖片     |
| `poly.dataPreview.*`               | 同它的    | 表格的主題、二進位檔旁寫出 JSON 與 schema、存檔後開啟，4 項，見上面的資料預覽         |
| `poly.swaggerViewer.*`             | 同 arjun  | 預覽伺服器的主機與連接埠、在瀏覽器開、標題只列檔名與縮放，5 項，見上面的 Swagger 預覽 |
| `poly.marp.*`                      | 同 marp   | 預覽的換行、HTML、數學式與主題，匯出的格式與瀏覽器，15 項，見上面的 Marp 投影片       |
| `poly.codeRunner.enabled`          | `false`   | Code Runner 的命令、選單與鍵（formulahendry.code-runner 的替代）                      |
| `poly.codeRunner.*`                | 同它的    | 各語言的命令、工作目錄、存檔、輸出面板或終端機與選單，22 項，見上面的 Code Runner     |

markdown 的 Enter／Tab／粗體斜體與 `Copy Path with Line Numbers`、重構命令沒有開關：它們
只在你按下去時才做事。每一項的完整說明在 settings.json 的 `poly` 區塊裡，就在那一項上方（英文或正體中文，照編輯器的語言）。
要逐項挑值不必開檔：命令 **Poly: Settings** 一列一項，從清單挑或輸入，寫回的就是那個區塊。

外部工具的版本、路徑與開關寫在 `poly.tools`，跟 `poly.toml` 的 `[tools]` 同一套鍵與值：

```jsonc
"poly": {
  "tools": {
    "shellcheck": "off",
    "tflint": "0.53.0",
  },
}
```

同一個工具兩邊都有寫時以這裡為準。專案層的格式化設定，以及要讓 CI 也照著跑的工具版本，寫在
`poly.toml`——見專案根目錄的 README。

## 未信任的資料夾

VSCode 以 Restricted Mode 開啟的資料夾裡，poly 照樣格式化與 lint，只是只用內嵌的引擎，不執行任何其他程式：

- 專案內的 prettier／biome／eslint、PATH 上的 rustfmt／golangci-lint 這類外部工具、`[tools]` 指到的路徑都不跑，
  也不下載工具與 JSON schema。rustfmt、clang-format 這類只有外部工具的語言，要等信任後才會格式化。
- Code Runner、`Poly: Lint (poly check)`、`Poly: Analyze Dead Code`、`Create go.work`、Git History、
  PlantUML、Markdown 的 PDF／PNG／JPEG 匯出都要等信任；點下去會說明原因，並提供「Manage Workspace Trust」。
- 資料夾 `.vscode/settings.json` 裡的 `poly` 設定不採用，只用使用者層的；`poly.toml` 的格式化選項照讀。

這些東西都可能由資料夾本身指定要跑什麼：`node_modules/.bin` 裡的腳本、`rust-toolchain.toml` 指定的工具鏈、
repo 的 git 設定裡的 `core.fsmonitor`。信任之後 poly 會重啟 daemon，不必重開視窗。

## Log

兩個輸出面板：**poly** 是 daemon 的（啟動、每次 lint／format），
**poly-editor** 是編輯器功能的（lens 為什麼沒畫之類）。要記多細，在輸出面板選好該面板後按右上的
齒輪（或 `Developer: Set Log Level`）選層級，即時生效，poly 沒有另外的設定：

- **Info**（預設）：啟動、每次 lint、失敗。
- **Debug**：poly 面板每個請求一行，帶檔案路徑與編輯器顯示的 `行:欄`、回了什麼、花多久；開檔、
  存檔、關檔；每次送出的診斷逐筆列出 `行:欄 來源/規則`（前 10 筆）；format 沒有改動時說為什麼
  （`[format] exclude` 排除了、poly 不格式化這個語言、Format 開關關著）；每開關一個檔一行 daemon 握著
  什麼（RSS、文件數、各快取）。
- **Trace**：再加上 daemon 收發的每則 LSP 訊息原文，每則截在 4 KB。

兩者都寫到磁碟上，是 `Developer: Open Extension Logs Folder` 打開的資料夾裡
`ricky.poly-lsp/` 底下的 `poly.log` 與 `poly-editor.log`，回報問題時附這兩個檔就夠了。WSL、SSH 的
遠端視窗裡 poly-lsp 跑在遠端，這兩個檔也在遠端的 `~/.vscode-server/data/logs/` 底下，不在本機；拿不到
時從輸出面板匯出。

## 設計理由

搬到 `dev_docs/vscode-syntax`。這裡只寫結論。
