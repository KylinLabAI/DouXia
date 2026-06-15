// Diagnostic script - run via: npx electron tests/diagnose-dom.cjs
// This opens the doubao page and dumps the DOM structure of messages
const { app, BrowserWindow, BrowserView } = require('electron')
const path = require('path')

app.disableHardwareAcceleration()

app.on('ready', async () => {
  const win = new BrowserWindow({ width: 1280, height: 900, show: false })
  
  const preloadPath = path.join(__dirname, '../out/preload/doubao-capture.js')
  const view = new BrowserView({
    webPreferences: {
      preload: preloadPath,
      sandbox: false
    }
  })
  win.setBrowserView(view)
  view.setBounds({ x: 0, y: 0, width: 1280, height: 900 })
  
  // Navigate to the test conversation
  const testUrl = 'https://www.doubao.com/chat/38429056453779202'
  console.log('Loading:', testUrl)
  await view.webContents.loadURL(testUrl)
  
  // Wait for page to fully render
  await new Promise(r => setTimeout(r, 5000))
  
  // Dump DOM structure analysis
  const analysis = await view.webContents.executeJavaScript(`
    (() => {
      var result = {};
      
      // 1. Check what's inside <main>
      var mainArea = document.querySelector('main') || document.querySelector('[role="main"]') || document.body;
      result.mainTag = mainArea.tagName;
      result.mainClass = (mainArea.className || '').substring(0, 200);
      
      // 2. Find all elements with role-like attributes
      var roleEls = document.querySelectorAll('[data-role], [data-testid], [data-e2e]');
      result.roleElements = Array.from(roleEls).slice(0, 20).map(el => ({
        tag: el.tagName,
        dataRole: el.getAttribute('data-role'),
        dataTestId: el.getAttribute('data-testid'),
        dataE2e: el.getAttribute('data-e2e'),
        className: (el.className || '').substring(0, 100),
        text: (el.textContent || '').substring(0, 80)
      }));
      
      // 3. Analyze the chat container structure
      // Walk down from main to find the scrollable chat area
      var chatContainer = null;
      var allEls = mainArea.querySelectorAll('*');
      for (var el of allEls) {
        var style = window.getComputedStyle(el);
        if (el.scrollHeight > el.clientHeight + 50 && 
            (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
            el.clientHeight > 200) {
          // This might be the chat scroll container
          var links = el.querySelectorAll('a[href*="/chat/"]');
          if (links.length === 0) { // Not the sidebar
            chatContainer = el;
            break;
          }
        }
      }
      
      if (chatContainer) {
        result.chatContainer = {
          tag: chatContainer.tagName,
          className: (chatContainer.className || '').substring(0, 200),
          childCount: chatContainer.children.length,
          scrollHeight: chatContainer.scrollHeight,
          clientHeight: chatContainer.clientHeight
        };
        
        // Analyze first-level children of chat container
        result.chatChildren = Array.from(chatContainer.children).slice(0, 30).map(child => ({
          tag: child.tagName,
          className: (child.className || '').substring(0, 150),
          childCount: child.children.length,
          textLength: (child.textContent || '').length,
          firstText: (child.textContent || '').substring(0, 100)
        }));
      }
      
      // 4. Look for markdown/content containers
      var mdEls = document.querySelectorAll('[class*="markdown"], [class*="Markdown"], [class*="message-content"], [class*="msg-content"]');
      result.markdownElements = Array.from(mdEls).slice(0, 10).map(el => ({
        tag: el.tagName,
        className: (el.className || '').substring(0, 200),
        text: (el.textContent || '').substring(0, 150),
        parentClass: (el.parentElement?.className || '').substring(0, 100),
        grandParentClass: (el.parentElement?.parentElement?.className || '').substring(0, 100)
      }));
      
      // 5. Look for user/assistant role indicators by class names
      var userEls = document.querySelectorAll('[class*="user"], [class*="User"], [class*="human"]');
      result.userClassElements = Array.from(userEls).slice(0, 10).map(el => ({
        tag: el.tagName,
        className: (el.className || '').substring(0, 150),
        text: (el.textContent || '').substring(0, 80)
      }));
      
      // 6. Look for avatar elements (avatars usually distinguish user vs assistant)
      var avatarEls = document.querySelectorAll('[class*="avatar"], [class*="Avatar"], img[alt]');
      result.avatarElements = Array.from(avatarEls).slice(0, 10).map(el => ({
        tag: el.tagName,
        className: (el.className || '').substring(0, 150),
        alt: el.getAttribute('alt'),
        src: (el.getAttribute('src') || '').substring(0, 100),
        parentClass: (el.parentElement?.className || '').substring(0, 100)
      }));
      
      // 7. Try React Fiber to find message data
      var fiberResults = [];
      var allDivs = mainArea.querySelectorAll('div');
      for (var div of allDivs) {
        var fiberKey = Object.keys(div).find(k => k.startsWith('__reactFiber'));
        if (!fiberKey) continue;
        try {
          var fiber = div[fiberKey];
          var f = fiber;
          for (var d = 0; d < 10 && f; d++) {
            if (f.memoizedProps) {
              var props = f.memoizedProps;
              // Look for message-like props
              if (props.message || props.content || props.item || props.data) {
                var data = props.message || props.item || props.data;
                if (data && (data.content || data.text || data.role || data.sender_type)) {
                  fiberResults.push({
                    depth: d,
                    propKeys: Object.keys(data).slice(0, 15),
                    role: data.role || data.sender_type || data.sender || '',
                    contentPreview: (data.content || data.text || '').substring(0, 100),
                    className: (div.className || '').substring(0, 100)
                  });
                  if (fiberResults.length >= 10) break;
                }
              }
            }
            f = f.return;
          }
        } catch(e) {}
        if (fiberResults.length >= 10) break;
      }
      result.fiberMessages = fiberResults;
      
      // 8. Simple text dump - what text blocks exist
      var textBlocks = [];
      var walker = document.createTreeWalker(mainArea, NodeFilter.SHOW_TEXT);
      var count = 0;
      while (walker.nextNode() && count < 200) {
        var text = walker.currentNode.textContent.trim();
        if (text.length > 20) {
          textBlocks.push({
            text: text.substring(0, 120),
            parentTag: walker.currentNode.parentElement?.tagName,
            parentClass: (walker.currentNode.parentElement?.className || '').substring(0, 80)
          });
          count++;
        }
      }
      result.textBlocks = textBlocks.slice(0, 30);
      
      return result;
    })()
  `)
  
  console.log(JSON.stringify(analysis, null, 2))
  
  process.exit(0)
})
