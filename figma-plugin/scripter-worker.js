async function designContextWebWorker(w) {
  // Runs in Scripter's documented iframe worker. The outer script retains
  // Plugin API access; this iframe only transports allowlisted messages.
  var config = await w.recv();
  w.document.body.innerHTML = '<main style="font:13px/1.6 system-ui;padding:12px"><b>Design Context · 网页桥接</b><p id="status">连接本机 MCP…</p><label>当前 Figma 文件链接<input id="url" style="box-sizing:border-box;width:100%;padding:8px;margin:8px 0" placeholder="https://www.figma.com/design/…"></label><button id="confirm">确认文件并连接</button><p>保持脚本运行。仅只读节点和官方原图导出。</p></main>';
  var status = w.document.getElementById('status');
  var ws, info, reconnectTimer, attempts = 0, pending = new Set();
  function identify(fileKey) { w.send({ type: 'IDENTIFY', fileKey: fileKey }); }
  function connect() {
    if (!info || !info.fileKey) return;
    clearTimeout(reconnectTimer);
    ws = new (w.WebSocket || WebSocket)('ws://localhost:' + config.port + '/plugin?token=' + encodeURIComponent(config.token));
    ws.onopen = function () { attempts = 0; ws.send(JSON.stringify({ type: 'FILE_INFO', data: info })); };
    ws.onmessage = function (event) {
      var msg = JSON.parse(event.data);
      if (msg.type === 'PING') { ws.send(JSON.stringify({ type: 'PONG' })); return; }
      if (msg.type === 'SERVER_HELLO' && msg.protocol !== config.protocol) { status.textContent = '桥接协议不一致，请重新生成脚本'; ws.close(1008); return; }
      if (msg.type === 'CONNECTED') { status.textContent = '已连接本机 MCP\n' + msg.data.fileName + ' · ' + msg.data.fileKey; return; }
      if (msg.id && ['GET_FILE_INFO', 'GET_DOCUMENT', 'GET_NODE', 'EXPORT_NODE', 'GET_IMAGE'].indexOf(msg.method) !== -1) {
        pending.add(msg.id);
        w.send({ type: 'COMMAND', id: msg.id, method: msg.method, params: msg.params });
      }
    };
    ws.onerror = function () { status.textContent = '本机连接失败；请允许浏览器的本地网络访问。未调用 REST 或网页 API。'; };
    ws.onclose = function (event) {
      pending.clear();
      if (event.code === 1008) { status.textContent = '连接被拒绝：' + (event.reason || '请重新生成脚本'); return; }
      status.textContent = '本机连接断开，自动重连中…';
      reconnectTimer = setTimeout(connect, Math.min(1000 * Math.pow(2, attempts++), 15000));
    };
  }
  w.onmessage = function (event) {
    var msg = event.data;
    if (msg.type === 'FILE_INFO') {
      info = msg.data;
      if (!info.fileKey) status.textContent = '当前文件：' + info.fileName + '；请粘贴当前文件链接确认。';
      else if (!ws || ws.readyState > 1) connect();
    } else if (msg.type === 'IDENTITY_ERROR') status.textContent = msg.error;
    else if (msg.type === 'DOCUMENT_CHANGE') {
      if (info) info.revision = msg.revision;
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
    } else if (msg.id && pending.delete(msg.id) && ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  };
  w.document.getElementById('confirm').onclick = function () {
    try {
      var url = new (w.URL || URL)(w.document.getElementById('url').value.trim());
      var match = url.pathname.match(/^\/(?:design|file)\/([A-Za-z0-9_-]+)/);
      if (url.protocol !== 'https:' || ['figma.com', 'www.figma.com'].indexOf(url.hostname) === -1 || !match) throw new Error('请粘贴当前 Figma 文件链接');
      identify(match[1]);
    } catch (error) { status.textContent = error.message; }
  };
  if (config.url) w.document.getElementById('url').value = config.url;
  identify();
  // Scripter documents awaiting the worker to keep its script alive. Closing
  // this window terminates the worker and the underlying socket.
  await new Promise(function () {});
}
