# MOMO 豆包桥接扩展（Chrome / Edge）

1. 保持 MOMO 桌宠运行（本地桥接 `http://127.0.0.1:47321`）。
2. 打开 `chrome://extensions`，开启「开发者模式」，选择「加载已解压的扩展程序」→ 选择本目录。
3. 打开 `https://www.doubao.com` 对话：发送问题后，MOMO 会显示「豆包 · 理解需求 / 组织回复 / 已完成」。

实现说明：扩展用通用 DOM 启发式（输入框回车/发送按钮 → `prompt.submitted`；回复文本变化 → `agent.replying`；页面安静 2.6 秒 → `turn.finished`），
豆包页面改版时可在 `content.js` 中调整 `latestReplyText()` 的选择器。
也可以直接调用 `POST http://127.0.0.1:47321/event` 上报统一事件。
