// Trigger the debug-dom handler on the running app
// Run: npx electron tests/trigger-debug.cjs
const { app, BrowserWindow } = require('electron')
const net = require('net')

app.disableHardwareAcceleration()

// Connect to the running app's remote debugging port and trigger the handler
// Actually, we can't easily do that. Instead, let's create a small HTTP endpoint.
// Better approach: just create a standalone script that accesses doubao directly.

app.on('ready', async () => {
  // Create a hidden window that loads doubao with login cookies from the user's session
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true, // show so we can see what's happening
    webPreferences: {
      partition: 'persist:doubao' // share session with main app
    }
  })

  const testUrl = 'https://www.doubao.com/chat/38429056453779202'
  console.log('Loading:', testUrl)
  await win.webContents.loadURL(testUrl)

  // Wait for page to render
  console.log('Waiting for page to render...')
  await new Promise(r => setTimeout(r, 8000))

  console.log('Current URL:', win.webContents.getURL())

  const analysis = await win.webContents.executeJavaScript(`
    (() => {
      var result = {};
      result.url = window.location.href;
      result.title = document.title;
      var mainArea = document.querySelector('main') || document.querySelector('[role="main"]') || document.body;
      result.mainTag = mainArea.tagName;

      // Find scrollable chat container (not sidebar)
      var chatContainer = null;
      var allDivs = mainArea.querySelectorAll('div');
      for (var ci = 0; ci < allDivs.length; ci++) {
        var c = allDivs[ci];
        var style = window.getComputedStyle(c);
        if (c.scrollHeight > c.clientHeight + 50 &&
            (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay') &&
            c.clientHeight > 200) {
          var chatLinks = c.querySelectorAll('a[href*="/chat/"]');
          if (chatLinks.length === 0) {
            chatContainer = c;
            break;
          }
        }
      }
      result.chatContainerFound = !!chatContainer;
      if (chatContainer) {
        result.chatContainerClass = (chatContainer.className || '').substring(0, 200);
        result.chatContainerChildren = chatContainer.children.length;
        result.chatChildrenSummary = Array.from(chatContainer.children).slice(0, 30).map(function(child, i) {
          return {
            idx: i,
            tag: child.tagName,
            class: (child.className || '').substring(0, 120),
            childCount: child.children.length,
            textLen: (child.textContent || '').trim().length,
            textPreview: (child.textContent || '').trim().substring(0, 150),
            height: child.offsetHeight || 0
          };
        });
        // Go one level deeper for the first few children
        result.deepChildren = [];
        for (var dc = 0; dc < Math.min(chatContainer.children.length, 5); dc++) {
          var parent = chatContainer.children[dc];
          result.deepChildren.push({
            parentIdx: dc,
            parentClass: (parent.className || '').substring(0, 100),
            children: Array.from(parent.children).slice(0, 10).map(function(ch, j) {
              return {
                idx: j,
                tag: ch.tagName,
                class: (ch.className || '').substring(0, 120),
                childCount: ch.children.length,
                textLen: (ch.textContent || '').trim().length,
                textPreview: (ch.textContent || '').trim().substring(0, 150),
                height: ch.offsetHeight || 0
              };
            })
          });
        }
      }

      // React Fiber analysis - find message-like props
      var fiberResults = [];
      for (var idx = 0; idx < allDivs.length && fiberResults.length < 30; idx++) {
        var el = allDivs[idx];
        var fiberKey = Object.keys(el).find(function(k) { return k.startsWith('__reactFiber'); });
        if (!fiberKey) continue;
        try {
          var fiber = el[fiberKey];
          var f = fiber;
          for (var d = 0; d < 15 && f; d++) {
            if (f.memoizedProps) {
              var props = f.memoizedProps;
              // Log ALL prop keys that contain message/content/chat/answer/text
              var pk = Object.keys(props);
              var interesting = pk.filter(function(k) {
                var kl = k.toLowerCase();
                return kl.includes('message') || kl.includes('content') || kl.includes('chat') ||
                       kl.includes('answer') || kl.includes('question') || kl.includes('turn') ||
                       kl.includes('text') || kl.includes('reply') || kl.includes('conversation') ||
                       kl.includes('sender') || kl.includes('role') || kl.includes('input');
              });
              if (interesting.length > 0) {
                var entry = {
                  elIdx: idx,
                  depth: d,
                  elClass: (el.className || '').substring(0, 80),
                  interestingProps: interesting,
                  allProps: pk.filter(function(k) { return k !== 'children' && k !== 'style'; }).slice(0, 20)
                };
                // Try to get values for interesting props
                for (var ip = 0; ip < interesting.length; ip++) {
                  var propVal = props[interesting[ip]];
                  if (propVal && typeof propVal === 'object') {
                    entry['val_' + interesting[ip]] = {
                      type: Array.isArray(propVal) ? 'array(' + propVal.length + ')' : 'object',
                      keys: Object.keys(propVal).slice(0, 15),
                      preview: JSON.stringify(propVal).substring(0, 300)
                    };
                  } else if (propVal !== undefined && propVal !== null) {
                    entry['val_' + interesting[ip]] = String(propVal).substring(0, 200);
                  }
                }
                fiberResults.push(entry);
              }
            }
            f = f.return;
          }
        } catch(e) {}
      }
      result.fiberResults = fiberResults;

      return result;
    })()
  `)

  console.log(JSON.stringify(analysis, null, 2))
  process.exit(0)
})
