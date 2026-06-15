/**
 * Standalone test: can we scrape messages from a specific Doubao conversation?
 * Target: "个人开发者出海APP/工具收费与回款方案" (vendor_id: 38430519091633922)
 * Expected: 13 questions + 13 answers = 26 messages
 *
 * Usage: npx electron scripts/test-scrape.js
 */
const { app, BrowserWindow } = require('electron')
const path = require('path')

const CONV_ID = '38430519091633922'
const CONV_URL = `https://www.doubao.com/chat/${CONV_ID}`

// Share login session with the main app
app.setPath('userData', path.join(app.getPath('appData'), 'doujia'))
app.commandLine.appendSwitch('disable-gpu-cache')

app.whenReady().then(async () => {
  console.log('[test] userData:', app.getPath('userData'))
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: { nodeIntegration: false, contextIsolation: true }
  })

  // First load chat homepage to check if we're logged in
  console.log('[test] Loading doubao.com/chat/ to check login...')
  try {
    await win.webContents.loadURL('https://www.doubao.com/chat/')
  } catch (e) {
    // Redirects (region-ban, login) cause ERR_ABORTED
    console.log('[test] Initial load redirected:', e.message)
  }
  await new Promise(r => setTimeout(r, 3000))
  const homeUrl = win.webContents.getURL()
  console.log('[test] Current URL:', homeUrl)
  if (homeUrl.includes('security') || homeUrl.includes('login') || homeUrl.includes('region-ban')) {
    console.log('[test] ERROR: Not logged in or region-banned. Current URL:', homeUrl)
    console.log('[test] Please run the main app first, login to Doubao, then close the main app before running this test.')
    app.quit()
    return
  }

  // Now navigate to target conversation
  console.log(`[test] Navigating to ${CONV_URL} ...`)
  await win.webContents.loadURL(CONV_URL)
  await new Promise(r => setTimeout(r, 5000))

  // Phase A: Check if .list_items exists and scrape visible messages
  for (let round = 0; round < 10; round++) {
    const result = await win.webContents.executeJavaScript(`
      (() => {
        var listItems = document.querySelector('.list_items');
        if (!listItems) return { ready: false, debug: 'no .list_items', url: window.location.href };

        var rows = listItems.children;
        var msgs = [];
        var skippedIndicators = 0, skippedShort = 0;
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          var text = (row.textContent || '').trim();
          if (text.length < 2) { skippedShort++; continue; }
          if (row.innerHTML.indexOf('v_list_top_indicator') !== -1) { skippedIndicators++; continue; }
          if (row.innerHTML.indexOf('v_list_bottom_indicator') !== -1) { skippedIndicators++; continue; }
          var role = 'user';
          if (row.querySelector('[data-copy-telemetry]')) role = 'assistant';
          msgs.push({ role: role, content: text.substring(0, 80) });
        }
        return {
          ready: true,
          url: window.location.href,
          totalChildren: rows.length,
          skippedIndicators: skippedIndicators,
          skippedShort: skippedShort,
          messageCount: msgs.length,
          msgs: msgs
        };
      })()
    `)

    console.log(`[test] Round ${round}: ready=${result.ready}, msgs=${result.messageCount || 0}, children=${result.totalChildren || 0}, url=${result.url}`)
    if (result.ready && result.messageCount > 0) {
      console.log(`\n[test] === Phase A: Found ${result.messageCount} visible messages ===`)
      result.msgs.forEach((m, i) => {
        console.log(`  [${i}] ${m.role}: ${m.content.substring(0, 60)}...`)
      })
      break
    }
    await new Promise(r => setTimeout(r, 2000))
  }

  // Phase B: Scroll-accumulate to get ALL messages
  console.log('\n[test] === Phase B: Scroll-accumulate ===')

  // Check if chat scroller exists
  const hasChatScroller = await win.webContents.executeJavaScript(`
    (() => {
      var listItems = document.querySelector('.list_items');
      if (!listItems) return false;
      var p = listItems.parentElement;
      while (p && p !== document.body) {
        var style = window.getComputedStyle(p);
        var oy = style.overflowY;
        if (p.scrollHeight > p.clientHeight + 50 &&
            (oy === 'auto' || oy === 'scroll' || oy === 'overlay')) {
          if (!p.querySelector('a[href*="/chat/"]') || p.querySelector('.list_items')) {
            p.setAttribute('data-test-chat-scroller', 'true');
            return { found: true, scrollHeight: p.scrollHeight, clientHeight: p.clientHeight, overflowY: oy };
          }
        }
        p = p.parentElement;
      }
      return { found: false };
    })()
  `)
  console.log('[test] Chat scroller:', JSON.stringify(hasChatScroller))

  if (hasChatScroller.found) {

    // ═══ Approach 1: React Fiber — extract all messages from component state ═══
    console.log('\n[test] === Approach 1: React Fiber data extraction ===')
    try {
    const fiberMsgs = await win.webContents.executeJavaScript(`
      (() => {
        try {
        var listItems = document.querySelector('.list_items');
        if (!listItems) return JSON.stringify({ found: false, debug: 'no .list_items' });

        var firstChild = listItems.children[0];
        if (!firstChild) return JSON.stringify({ found: false, debug: 'no children' });

        var fiberKey = Object.keys(firstChild).find(function(k) { return k.startsWith('__reactFiber'); });
        if (!fiberKey) return JSON.stringify({ found: false, debug: 'no fiber key' });

        function safeTag(f) {
          if (!f.type) return '?';
          if (typeof f.type === 'string') return f.type;
          if (f.type.displayName) return f.type.displayName;
          if (f.type.name) return f.type.name;
          return 'anon';
        }
        function safeKeys(obj) {
          try { return obj && typeof obj === 'object' ? Object.keys(obj).slice(0,15).join(',') : 'non-obj'; }
          catch(e) { return 'error'; }
        }

        var fiber = firstChild[fiberKey];
        var f = fiber;
        var attempts = [];
        for (var d = 0; d < 30 && f; d++) {
          if (f.memoizedProps) {
            var props = f.memoizedProps;
            for (var key in props) {
              try {
                var val = props[key];
                if (Array.isArray(val) && val.length > 5) {
                  attempts.push({ depth: d, key: key, len: val.length, sampleKeys: safeKeys(val[0]), tag: safeTag(f) });
                }
              } catch(e) {}
            }
          }
          if (f.memoizedState) {
            var s = f.memoizedState;
            for (var si = 0; si < 10 && s; si++) {
              try {
                if (s.memoizedState && Array.isArray(s.memoizedState) && s.memoizedState.length > 5) {
                  attempts.push({ depth: d, key: 'state[' + si + ']', len: s.memoizedState.length, sampleKeys: safeKeys(s.memoizedState[0]), tag: safeTag(f) });
                }
              } catch(e) {}
              s = s.next;
            }
          }
          f = f.return;
        }

        // Also try the listItems element itself
        var listFiberKey = Object.keys(listItems).find(function(k) { return k.startsWith('__reactFiber'); });
        if (listFiberKey) {
          var lf = listItems[listFiberKey];
          for (var d = 0; d < 15 && lf; d++) {
            if (lf.memoizedProps) {
              for (var key in lf.memoizedProps) {
                try {
                  var val = lf.memoizedProps[key];
                  if (Array.isArray(val) && val.length > 5) {
                    attempts.push({ depth: d, key: 'list.' + key, len: val.length, sampleKeys: safeKeys(val[0]), tag: safeTag(lf) });
                  }
                } catch(e) {}
              }
            }
            lf = lf.return;
          }
        }

        return JSON.stringify({ found: attempts.length > 0, attempts: attempts });
        } catch(e) { return JSON.stringify({ found: false, error: e.message }); }
      })()
    `)
    console.log('[test] Fiber search:', fiberMsgs)
    } catch (e) {
      console.log('[test] Fiber approach failed:', e.message)
    }

    // ═══ Approach 2: Reliable scroll-to-top + accumulate ═══
    console.log('\n[test] === Approach 2: Reliable scroll-to-top + accumulate ===')

    // Init accumulator
    await win.webContents.executeJavaScript(`window.__test_msgs = {};`)

    // Reliable scroll to top: keep setting scrollTop=0 until it sticks
    for (let attempt = 0; attempt < 20; attempt++) {
      const pos = await win.webContents.executeJavaScript(`
        (() => {
          var c = document.querySelector('[data-test-chat-scroller="true"]');
          if (!c) return { top: -1 };
          c.scrollTop = 0;
          c.dispatchEvent(new Event('scroll', { bubbles: true }));
          return { top: c.scrollTop, height: c.scrollHeight, client: c.clientHeight };
        })()
      `)
      console.log(`[test] scroll-to-top attempt ${attempt}: scrollTop=${pos.top}, scrollHeight=${pos.height}`)
      if (pos.top === 0) {
        // Wait for virtual list to render top content, then verify
        await new Promise(r => setTimeout(r, 1000))
        const verify = await win.webContents.executeJavaScript(`
          document.querySelector('[data-test-chat-scroller="true"]').scrollTop
        `)
        if (verify === 0) {
          console.log('[test] Confirmed at top, scrollHeight now:', await win.webContents.executeJavaScript(
            `document.querySelector('[data-test-chat-scroller="true"]').scrollHeight`
          ))
          break
        }
      }
      await new Promise(r => setTimeout(r, 500))
    }
    // Extra wait for virtual list to fully render top items
    await new Promise(r => setTimeout(r, 2000))

    // Collect and scroll — with detailed diagnostics
    let prevCount = 0, noChange = 0
    for (let scroll = 0; scroll < 100; scroll++) {
      const info = await win.webContents.executeJavaScript(`
        (() => {
          var listItems = document.querySelector('.list_items');
          if (!listItems) return { count: 0, debug: 'no .list_items' };
          var rows = listItems.children;
          var newKeys = [];
          for (var i = 0; i < rows.length; i++) {
            var row = rows[i];
            var text = (row.textContent || '').trim();
            if (text.length < 2) continue;
            if (row.innerHTML.indexOf('v_list_top_indicator') !== -1) continue;
            if (row.innerHTML.indexOf('v_list_bottom_indicator') !== -1) continue;
            var role = 'user';
            if (row.querySelector('[data-copy-telemetry]')) role = 'assistant';
            var key = role + ':' + text.slice(0, 100);
            if (!window.__test_msgs[key]) {
              window.__test_msgs[key] = { role: role, content: text.slice(0, 30000) };
              newKeys.push(role + ':' + text.slice(0, 40));
            }
          }
          var c = document.querySelector('[data-test-chat-scroller="true"]');
          var scrollBefore = c ? c.scrollTop : -1;
          if (c) {
            c.scrollTop += c.clientHeight * 0.7;
            c.dispatchEvent(new Event('scroll', { bubbles: true }));
          }
          var scrollAfter = c ? c.scrollTop : -1;
          return {
            count: Object.keys(window.__test_msgs).length,
            visibleChildren: rows.length,
            newMsgs: newKeys,
            scrollBefore: Math.round(scrollBefore),
            scrollAfter: Math.round(scrollAfter),
            scrollMax: c ? c.scrollHeight - c.clientHeight : -1
          };
        })()
      `)

      console.log(`[test] Round ${scroll}: total=${info.count}, visible=${info.visibleChildren}, new=${info.newMsgs.length}, scroll=${info.scrollBefore}->${info.scrollAfter}/${info.scrollMax}`)
      if (info.newMsgs.length > 0) {
        info.newMsgs.forEach(k => console.log(`  NEW: ${k}`))
      }

      if (info.count === prevCount) {
        noChange++
        if (noChange >= 5) {
          console.log(`[test] Scroll done at round ${scroll}, total: ${info.count}`)
          break
        }
      } else {
        noChange = 0
        prevCount = info.count
      }
      await new Promise(r => setTimeout(r, 800))
    }

    // Get accumulated messages
    const allMsgs = await win.webContents.executeJavaScript(`
      (() => {
        var result = Object.values(window.__test_msgs);
        delete window.__test_msgs;
        return result;
      })()
    `)

    console.log(`\n[test] === RESULT: ${allMsgs.length} total messages ===`)
    const users = allMsgs.filter(m => m.role === 'user')
    const assistants = allMsgs.filter(m => m.role === 'assistant')
    console.log(`[test] User messages: ${users.length}`)
    console.log(`[test] Assistant messages: ${assistants.length}`)
    console.log('\n[test] All messages:')
    allMsgs.forEach((m, i) => {
      console.log(`  [${i}] ${m.role}: ${m.content.substring(0, 70)}...`)
    })
  } else {
    console.log('[test] No chat scroller found — cannot scroll-accumulate')
  }

  console.log('\n[test] Done.')
  app.quit()
})
