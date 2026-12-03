# 🎄 My Christmas Tree — AI 3D 聖誕樹互動遊戲

拍下身邊的任何物品，它會變成聖誕樹上獨一無二的 3D 吊飾。
不用註冊、不用登入，打開網頁就能玩。

---

## 1. 最快開始（5 分鐘）

**只需要安裝 Node.js，不需要 `npm install`**（本專案沒有任何第三方套件）。

1. 到 <https://nodejs.org> 下載並安裝 **LTS 版本**（20 版以上）。
2. 解壓縮 `my-christmas-tree.zip`，例如放到 `文件\my-christmas-tree`。
3. 在資料夾裡的空白處按 **Shift + 右鍵 →「在終端機中開啟」**（或開啟 PowerShell 後 `cd` 到這個資料夾）。
4. 輸入：

   ```bash
   node server/server.mjs
   ```

5. 看到 `🎄 My Christmas Tree 已啟動：http://127.0.0.1:5173` 後，用瀏覽器開啟 <http://localhost:5173>。

> 第一次開啟時電腦需要連網，因為 3D 函式庫（Three.js）與字型從 CDN 載入。

### 沒有 API 金鑰也能玩

沒有設定任何金鑰時，遊戲會自動使用 **2.5D 備援模式**：在你的瀏覽器裡去背，做成有厚度、亮面、可擺動的立體吊飾。
想先體驗「AI 3D 模式」的完整流程（不花錢），可以用模擬模式：

```bash
node server/server.mjs --mock
```

模擬模式會產生一個示範用的金色鈴鐺模型，畫面上會標示「模擬模型」，**不是真的 AI 生成**。

### 用手機玩（同一個 Wi-Fi）

1. 建立 `.env`（見下一節），把 `HOST=127.0.0.1` 改成 `HOST=0.0.0.0`。
2. 重新啟動伺服器，在 Windows 用 `ipconfig` 查電腦的 IPv4 位址（例如 `192.168.1.23`）。
3. 手機瀏覽器開 `http://192.168.1.23:5173`。按「拍照」會直接開啟手機相機。
4. 如果 Windows 防火牆跳出提示，選「允許私人網路」。

---

## 2. API 金鑰與環境變數設定

1. 複製 `.env.example`，改名為 `.env`（和 `package.json` 放在同一層）。
2. 填入你要用的金鑰，存檔，重新啟動伺服器。
3. 遊戲右上角「ⓘ」可以看到目前啟用了哪些服務。

| 變數 | 用途 | 必填？ |
|---|---|---|
| `MESHY_API_KEY` | Meshy Image-to-3D（推薦） | 擇一 |
| `FAL_KEY` | fal.ai（Hunyuan3D 等模型） | 擇一 |
| `IMAGE3D_PROVIDER` | `auto` / `meshy` / `fal` / `mock` | 否，預設 `auto` |
| `MESHY_TARGET_POLYCOUNT` | 模型面數上限，越低手機越順 | 否，預設 12000 |
| `ANTHROPIC_API_KEY` | AI 物品辨識（自動命名、描述特徵） | 否 |
| `HOST` / `PORT` | 伺服器位址與連接埠 | 否 |
| `MAX_IMAGE_MB` 等 | 上傳大小、逾時、每小時次數限制 | 否 |

**安全提醒**

- 金鑰只會存在伺服器的 `.env`，前端程式碼完全拿不到。
- 不要把 `.env` 傳給別人或上傳到 GitHub（專案已附 `.gitignore`）。
- 這些服務都是**付費**的，每生成一個吊飾就會扣點數。建議先在服務商後台設定用量上限。

### 如何取得金鑰

- **Meshy**：註冊 <https://www.meshy.ai> → Settings → API → 建立金鑰。API 使用預付點數，需先購買 API credits。
- **fal.ai**：註冊 <https://fal.ai> → Dashboard → Keys。依次計費。
- **Anthropic**：<https://console.anthropic.com> → API Keys。

---

## 3. Image-to-3D 服務比較（2026 年 12 月查詢）

| 服務 | 輸入 | 輸出 | 價格（官方頁面） | 備註 |
|---|---|---|---|---|
| **Meshy**（預設） | 1 張圖，可直接傳 data URI（JPG/PNG/WebP，≤20MB） | GLB / OBJ / FBX / USDZ…，可選 PBR 貼圖 | Image to 3D：Meshy 6 / 7.1 約 20 點（無貼圖）～30 點（含貼圖） | 可指定 `target_polycount`，最適合手機效能控制 |
| **fal.ai – Hunyuan3D v2 mini** | 圖片網址 | GLB | 約 US$0.1／次（白模），有貼圖約 3 倍 | 依次計費、免訂閱 |
| fal.ai – Tripo / Trellis 等 | 圖片網址 | GLB | 各模型不同（約 US$0.2–0.5） | 只要改 `FAL_MODEL` 即可試用（輸出欄位若不同可能需小改） |

授權：Meshy 付費方案可商用（免費方案為 CC BY 4.0）；fal.ai 依各模型條款，正式商用前請再確認。
價格與規格可能變動，請以官方頁面為準：<https://docs.meshy.ai/api/pricing>、<https://fal.ai/pricing>。

> ⚠️ 本專案**實際串接**了 Meshy 與 fal.ai 的 API 介面（依官方文件撰寫），但開發時沒有你的金鑰，**沒有用真的金鑰跑過付費生成**。設定金鑰後第一次使用，請先生成一個吊飾確認正常。

---

## 4. 遊戲流程

1. **拍照 / 相簿**：手機會開啟系統相機；電腦可用視訊鏡頭或上傳檔案。支援 JPG、PNG、WebP、HEIC（非 Safari 瀏覽器會自動下載轉檔器轉成 JPG）。
2. **預覽**：可重新拍攝、取名字、選擇生成方式（自動／AI 3D／2.5D）。
3. **生成**（顯示 5 個真實步驟）：分析照片 → 辨識物品 → 建立 3D 模型 → 準備吊飾 → 掛上聖誕樹。
4. **掛上樹**：自動挑選空的樹枝，檢查不穿透枝葉、不和其他吊飾重疊，加上金色掛鉤與紅色掛繩，播放落下、擺動、停止動畫。
5. **互動**：拖曳旋轉、滾輪／雙指縮放（會往游標位置放大）、右鍵／雙指拖曳上下移動、點吊飾放大檢視（可改名、看原始照片與日期、移除）。
6. **收藏**：右上角「我的收藏」列出所有吊飾。重新整理後全部恢復在原本的位置。

失敗時會顯示原因，可「重新生成」或「改用 2.5D 吊飾」，照片會保留。

---

## 5. 專案架構

```
my-christmas-tree/
├─ server/                 後端（Node.js 內建模組，免安裝）
│  ├─ server.mjs           HTTP 伺服器、靜態檔、任務 API、限流、防重複送出
│  ├─ env.mjs              .env 讀取與設定
│  ├─ image.mjs            照片驗證（檢查真實檔頭，不信任副檔名）
│  └─ providers/
│     ├─ meshy.mjs         Meshy Image-to-3D
│     ├─ fal.mjs           fal.ai 佇列 API
│     ├─ vision.mjs        Anthropic 物品辨識
│     ├─ mock.mjs          模擬模式（產生示範 GLB）
│     └─ http.mjs          逾時、錯誤訊息、模型下載大小限制
├─ public/                 前端
│  ├─ index.html           介面
│  ├─ css/app.css          樣式（手機直式／橫式／電腦）
│  └─ js/
│     ├─ main.js           流程控制、生成管線、收藏、詳情
│     ├─ scene.js          3D 場景、燈光、雪、背景燈光、相機操作、點選
│     ├─ tree.js           程序化聖誕樹（固定亂數種子）
│     ├─ ornaments.js      GLB 載入與最佳化、2.5D 擠出、掛載演算法、擺動動畫
│     ├─ imageproc.js      解碼、HEIC 轉檔、本機去背、輪廓、主色
│     ├─ storage.js        IndexedDB
│     └─ api.js            API 用戶端（逾時、錯誤處理）
├─ tests/                  自動測試
├─ types/                  型別檢查用宣告
└─ data/models/            暫存 AI 模型（1 小時後自動清除）
```

### API

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/config` | 目前啟用的服務 |
| POST | `/api/recognize` | 物品辨識（需 `ANTHROPIC_API_KEY`） |
| POST | `/api/jobs` | 建立 3D 生成任務，body：`{ image: dataURL, idempotencyKey }` |
| GET | `/api/jobs/:id` | 查詢狀態與進度 |
| DELETE | `/api/jobs/:id` | 取消任務 |
| GET | `/api/models/:file.glb` | 下載產生的模型 |

所有 API 都需要 `X-Session-Id`（瀏覽器自動產生的匿名編號），其他訪客查不到你的任務。

### 資料儲存：個人制（預設）

- **每個人各自一棵樹**，不用登入。照片、去背圖、3D 模型和掛載位置都存在**玩家自己瀏覽器的 IndexedDB**，其他訪客看不到。
- 伺服器只暫存 AI 生成中的模型（1 小時後自動刪除），不保存任何人的樹，所以 **Render 免費方案就夠用**。
- 注意：樹綁在「這台裝置的這個瀏覽器」。換手機、換瀏覽器、清除瀏覽資料或使用無痕模式，會看到一棵新的空樹。

### 選用：大家共用一棵樹

設定 `SHARED_TREE=on` 即可切換成所有訪客共用一棵樹（每 8 秒同步；原始照片只有掛上的人看得到；只有本人能改名或移除；`ADMIN_TOKEN` 可移除不當吊飾）。
共用模式的資料存在伺服器的 `DATA_DIR`，正式使用需要持久化磁碟（Render 需付費方案＋ Disk，掛在 `/var/data` 並設 `DATA_DIR=/var/data`）。

---

## 6. 測試

```bash
npm test                 # 後端 API 測試（18 項，含共享聖誕樹）
npx -y typescript tsc -p tsconfig.json        # 後端型別檢查
npx -y typescript tsc -p tsconfig.web.json    # 前端型別檢查
```

前端的去背、檔案驗證、IndexedDB 測試頁：啟動伺服器後，把 `tests/imageproc.html` 複製到 `public/` 再開啟。

---

## 7. 正式部署教學

這是「Node 伺服器 + 靜態前端」的專案，需要能長時間執行 Node 的主機（不能只放在純靜態空間，否則只有 2.5D 模式能用）。

### 費用說明

預設的個人制不需要持久化硬碟，Render **免費方案**即可。專案附有 `render.yaml`：在 Render 選 **New → Blueprint** 並選擇你的倉庫，就會自動帶入設定。
（只有改用 `SHARED_TREE=on` 共用模式時，才需要付費方案＋磁碟。）

### 方案 A：Render（最簡單）

1. 把專案上傳到 GitHub（確認 `.env` **沒有**被上傳）。
2. 到 <https://render.com> → New → **Web Service** → 選你的 repo。
3. 設定：
   - Runtime：Node
   - Build Command：留空（或 `echo skip`）
   - Start Command：`node server/server.mjs`
4. 在 **Environment** 加入：`HOST=0.0.0.0`、`ADMIN_TOKEN=（自己設的長亂碼）`、`MESHY_API_KEY=...`（其他依需要）。Render 會自動提供 `PORT`。
   （選用）若改成 `SHARED_TREE=on` 共用模式：Instance Type 選 **Starter**，在 **Advanced → Add Disk** 把 Mount Path 設為 `/var/data`，並加上 `DATA_DIR=/var/data`。
5. 部署完成後會得到 `https://xxx.onrender.com` 網址，手機開這個網址即可（HTTPS 下網頁相機也能用）。

> 免費方案閒置一段時間會休眠，第一次開啟較慢；`data/models` 是暫存區，重新部署會清空，這沒關係（模型已存在玩家的瀏覽器）。

### 方案 B：Railway / Fly.io

同樣設定 Start Command 為 `node server/server.mjs`、環境變數 `HOST=0.0.0.0` 與金鑰即可。

### 方案 C：自己的 VPS（Ubuntu）

```bash
# 安裝 Node.js 22 LTS 後
git clone <你的 repo> && cd my-christmas-tree
cp .env.example .env && nano .env      # 填金鑰，HOST=127.0.0.1
sudo npm i -g pm2 && pm2 start server/server.mjs --name xmas && pm2 save
```

前面用 Nginx 或 Caddy 反向代理到 `127.0.0.1:5173` 並開啟 HTTPS（Caddy 會自動申請憑證）。
Nginx 記得設定 `client_max_body_size 12m;`。

### 正式上線前的檢查

- [ ] 在服務商後台設定每月用量上限（避免被大量呼叫）
- [ ] 視需要調低 `JOBS_PER_HOUR`
- [ ] 使用 HTTPS

---

## 8. 尚未完成的功能與原因

| 項目 | 狀態 | 原因 / 說明 |
|---|---|---|
| React / Vite / Tailwind | 未使用 | 開發環境無法下載 npm 套件，改用原生 JS 模組 + Three.js（CDN）。好處是**不用安裝、不用建置**就能執行；功能不受影響。日後要改 React Three Fiber 可沿用同樣的模組切分。 |
| 用真實金鑰測試 Meshy / fal.ai | 未測試 | 沒有你的 API 金鑰，且屬付費操作。已依官方文件實作並以「錯誤金鑰」「模擬模式」測過完整流程與錯誤處理。 |
| AI 自動轉換成「Q 版收藏品」風格 | 部分 | 目前以照片忠實生成（保留辨識度）。可再加「先用 image-to-image 轉成可愛風格再做 3D」，但每次會多一筆費用。 |
| 伺服器端模型減面 | 未做 | 改由服務商參數控制面數（Meshy `target_polycount`），前端會自動把大於 1024px 的貼圖縮小。 |
| 本機去背品質 | 有限制 | 2.5D 模式的去背在「背景單純」時效果很好；背景複雜時會改成圓角相框形狀。AI 3D 模式由服務商自行去背。 |
| ESLint | 未執行 | 環境無法安裝 ESLint；改用 TypeScript 嚴格型別檢查所有 JS 檔。 |
| 分享自己的樹給朋友看 | 未做 | 個人樹存在瀏覽器裡，別人無法瀏覽。可擴充成「每人一個分享網址」（需伺服器儲存）。 |
| 跨裝置同步 | 未做 | 沒有登入系統，所以手機和電腦的樹是分開的。 |
| 自動內容審查 | 未做 | 僅在共用模式需要；目前靠 `ADMIN_TOKEN` 手動移除。 |
| 離線使用 | 不支援 | 3D 函式庫從 CDN 載入，需要網路。 |
