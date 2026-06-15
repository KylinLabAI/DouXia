// Check how many messages the API returns for WebRTC conversation
// Run via: electron scripts/check-api-count.js
// This creates a hidden BrowserWindow, loads doubao, and calls the API

const { app, BrowserWindow } = require('electron')
const path = require('path')

app.setPath('userData', path.join(app.getPath('appData'), 'doujia'))

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 800, height: 600, show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true }
  })

  await win.loadURL('https://www.doubao.com/chat/')
  console.log('Loaded doubao, waiting 5s...')
  await new Promise(r => setTimeout(r, 5000))

  const targetId = '38430607703706114' // WebRTC conversation

  const result = await win.webContents.executeJavaScript(`
    (async () => {
      try {
        var all = [];
        var seen = new Set();
        var anchor = 9007199254740991;
        var hasMore = true;
        var pages = 0;
        var skippedNoText = [];

        while (hasMore && pages < 50) {
          var body = {
            cmd: 3100,
            uplink_body: {
              pull_singe_chain_uplink_body: {
                conversation_id: '${targetId}',
                anchor_index: anchor,
                conversation_type: 3,
                direction: 1,
                limit: 20,
                ext: {},
                filter: { index_list: [] }
              }
            },
            sequence_id: crypto.randomUUID(),
            channel: 2,
            version: '1'
          };

          var resp = await fetch('/im/chain/single?version_code=20800&language=zh&device_platform=web&aid=497858&real_aid=497858&pkg_type=release_version', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json; encoding=utf-8',
              'Agw-Js-Conv': 'str'
            },
            body: JSON.stringify(body)
          });

          var data = await resp.json();
          if (data.status_code && data.status_code !== 0) {
            return JSON.stringify({ error: 'api_error', status: data.status_code, desc: data.status_desc });
          }

          var dl = data.downlink_body && data.downlink_body.pull_singe_chain_downlink_body;
          var msgs = (dl && dl.messages) || [];
          if (msgs.length === 0) break;

          for (var m of msgs) {
            if (seen.has(m.message_id)) continue;
            seen.add(m.message_id);

            var text = '';
            try {
              var c = JSON.parse(m.content || '{}');
              text = c.text || '';
            } catch(e) {
              text = m.content || '';
            }

            all.push({
              idx: parseInt(m.index_in_conv) || 0,
              role: m.user_type === 1 ? 'user' : 'assistant',
              hasText: !!text,
              textLen: text.length,
              preview: (text || m.content || '').substring(0, 60),
              contentType: m.content_type,
              contentLen: (m.content || '').length
            });

            if (!text) {
              skippedNoText.push({
                idx: parseInt(m.index_in_conv),
                contentType: m.content_type,
                contentKeys: Object.keys(JSON.parse(m.content || '{}')).join(','),
                contentPreview: (m.content || '').substring(0, 200)
              });
            }
          }

          var minIdx = Math.min.apply(null, msgs.map(m => parseInt(m.index_in_conv) || 0));
          anchor = minIdx;
          hasMore = dl.has_more !== false && msgs.length >= 20;
          pages++;
        }

        all.sort((a, b) => a.idx - b.idx);
        return JSON.stringify({ total: all.length, withText: all.filter(m => m.hasText).length, skippedNoText, pages, messages: all });
      } catch(e) {
        return JSON.stringify({ error: e.message });
      }
    })()
  `)

  try {
    const data = JSON.parse(result)
    console.log(`API total: ${data.total}, with text: ${data.withText}, pages: ${data.pages}`)
    if (data.skippedNoText && data.skippedNoText.length > 0) {
      console.log('Messages WITHOUT text (skipped by import):')
      data.skippedNoText.forEach(m => console.log(`  idx=${m.idx} type=${m.contentType} keys=${m.contentKeys} preview=${m.contentPreview}`))
    }
    console.log('All messages:')
    data.messages.forEach(m => console.log(`  idx=${m.idx} [${m.role}] hasText=${m.hasText} len=${m.textLen} "${m.preview}"`))
  } catch {
    console.log('Raw:', result)
  }

  app.quit()
})
