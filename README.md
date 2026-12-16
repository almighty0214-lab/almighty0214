# 感染鬼抓人雲端版

正式遊戲：https://infection-tag-play.onrender.com/

已於 Render 新加坡以 Node.js 24.24.0、Free 單一實例部署。公開網址已驗證雙人入房、開局倒數及 QR Code；50 人已完成本機自動測試，尚未完成雲端 50 人效能測試。

部署後，玩家可使用各自的行動網路加入同一房間。房主開啟公開 HTTPS 網址建立房間，按右上角房間按鈕顯示 QR Code。玩家掃碼後輸入暱稱，再按加入。

## 已包含的功能

- 同房最多 50 人，手機搖桿與衝刺。
- 經典感染、道具模式，兩種模式每局 120 秒。
- 道具隨機重生，含護盾、能量飲與鬼專用放大道具。
- 放大角色、大地圖、倒數與 QR Code 分享。
- 同一服務提供網頁與 WebSocket，房間狀態由單一程序管理。

## 部署到 Render

此目錄可作為 Git 儲存庫根目錄。內附 render.yaml，指定新加坡、Node.js、單一實例、/healthz 健康檢查。預設 free 方案供初次部署驗證，正式活動前請在實際主機跑 50 人測試，再依結果選擇運算方案。付費方案須由帳號持有人確認費用。

1. 將此資料夾的內容推送到你可供 Render 存取的 Git 儲存庫。
2. 在 Render 選擇 New → Blueprint，連接該儲存庫並套用 render.yaml。
3. 部署成功後使用 Render 回傳的 HTTPS 網址開房。
4. 兩支手機分別使用各自的行動網路，驗證掃碼、入房與開局，再做 50 人同房測試。

也可以建立 Web Service，Language 選 Node，Build Command 設為 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`，Start Command 設為 `node start.mjs`，環境變數 NODE_VERSION 設為 24.24.0，Health Check Path 設為 /healthz。將服務維持單一實例。平台會提供 PORT，程式會自動採用。Dockerfile 保留供其他平台使用。

## 本機驗證

需 Node.js 24 或更新版本。在此目錄執行 npm ci --omit=dev，再執行 npm start。完成後使用 http://localhost:3000。啟動程序必須持續運作。

網頁與伺服器已建置於 runtime，source 內附可編輯的完整原始碼。修改 source 後，需依 source/package.json 的 build 指令重建，並將輸出更新到 runtime/dist 及 runtime/web。

## 對戰狀態

目前房間與分數保留在伺服器記憶體。部署、重新啟動或休眠後需重新建立房間。Free 服務有休眠與資源限制，詳見 https://render.com/docs/free 。

## 驗證範圍

部署前可執行 node cloud-check.mjs，在本機檢查兩種模式各有 50 個 WebSocket 玩家加入、同步開局、120 秒倒數與持續移動。這個測試使用本機伺服器。正式雲端效能及 4G／5G 實際延遲需於部署後驗證。

原始遊戲採 MIT 授權，詳見 source/LICENSE。QR Code 元件授權位於 licenses。
