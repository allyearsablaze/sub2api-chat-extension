const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { launchBrowser } = require('./browser.cjs')
const root = path.resolve('dist');
let passes = 0;
const eq = (name, actual, expected) => { assert.deepEqual(actual, expected, name); passes++; console.log('PASS', name); };
const server = http.createServer((req,res)=> {
  const pathname = decodeURIComponent(new URL(req.url,'http://localhost').pathname).replace(/^\/chat-app\/?/, '');
  const file = path.join(root, pathname || 'index.html');
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  const mime = {'.html':'text/html','.js':'application/javascript','.css':'text/css','.png':'image/png','.webp':'image/webp'}[path.extname(file)] || 'application/octet-stream';
  res.writeHead(200,{'Content-Type':mime}); res.end(fs.readFileSync(file));
});
(async()=> {
  await new Promise(r=>server.listen(8901,'127.0.0.1',r));
  const browser = await launchBrowser(chromium);
  const context = await browser.newContext({ viewport: {width:1440,height:1000} });
  await context.addInitScript(() => {
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { copied = String(text) } } })
    Object.defineProperty(window, '__copiedText', { configurable: true, get: () => copied })
    window.__chatCount = 0
  })
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  let keyIds = [11,22], models = ['alpha','deepseek-flash'], delay=30, failRequest=false;
  const chats = [];
  await context.route('**/api/v1/**', async route=> {
    const url = route.request().url();
    const data = url.includes('groups/available') ? [{id:1,name:'通用',platform:'openai'}] : {items:keyIds.map(id=>({id,name:`密钥${id}`,key:`sk-test-${id}`,group_id:1,status:'active'}))};
    await route.fulfill({json:{code:0,data}});
  });
  await context.route('**/v1/models', route=>route.fulfill({json:{data:models.map(id=>({id}))}}));
  await context.route('**/v1/chat/completions', async route=> {
    chats.push(JSON.parse(route.request().postData()));
    await page.evaluate(() => { window.__chatCount += 1 });
    await new Promise(r=>setTimeout(r,delay));
    if(failRequest) return route.fulfill({status:400,json:{error:{message:'test failure'}}});
    await route.fulfill({headers:{'content-type':'text/event-stream'},body:[
      {choices:[{delta:{content:'测试回复完成'}}]},
      {choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}}
    ].map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n'});
  });
  const base='http://127.0.0.1:8901/chat-app/';
  const wait = async()=>{await page.waitForFunction(()=>!document.querySelector('.topbar select')?.disabled);};
  await page.goto(base);
  await page.evaluate(()=>localStorage.setItem('auth_token','test-user'));
  await page.reload(); await wait();
  const keySelect = page.locator('.topbar select').nth(0), modelSelect = page.locator('.topbar select').nth(1);
  const create = async()=> { await page.locator('.rail-head .icon-btn').click(); await page.waitForFunction(()=>!document.querySelector('.composer textarea')?.disabled); };
  const open = async()=> {await page.getByTitle('模型参数',{exact:true}).click(); await page.locator('.dialog').waitFor();};
  const field = (name)=>page.locator('.dialog .field').filter({hasText:name});
  const save = async()=> {await page.locator('.dialog .btn.primary',{hasText:'保存'}).click(); await page.waitForFunction(()=>document.querySelector('.foot-hint .status')?.textContent.includes('参数已保存'));};
  const read = async()=> {
    await open();
    const result = {
      context:await field('context_window').locator('input').inputValue(),
      modalities:await page.locator('.chip.on').allTextContents(),
      effort:await field('reasoning_effort').locator('select').inputValue(),
      temperature:await field('temperature').locator('input').inputValue(),
      timeout:await field('tool_timeout_ms').locator('input').inputValue(),
    };
    await page.locator('.dialog .x').click(); return result;
  };
  const data = async()=>page.evaluate(async()=> {
    const req=indexedDB.open('smartpage_agent');
    const db=await new Promise((r,j)=>{req.onsuccess=()=>r(req.result);req.onerror=()=>j(req.error)});
    const tx=db.transaction('sessions','readonly'); const q=tx.objectStore('sessions').getAll();
    const rows=await new Promise((r,j)=>{q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error)});db.close();
    return { rows, ui:JSON.parse(localStorage.getItem('s2chat_ui_state_v1')||'{}'), list:JSON.parse(localStorage.getItem('s2chat_session_cache_v1')||'{}') };
  });
  const send = async(text)=> {
    await page.locator('.composer textarea').fill(text); await page.locator('.composer .btn.primary').click();
    await page.waitForFunction(()=>document.querySelector('.composer .btn.primary')?.textContent.trim()==='发送');
  };
  // Non-first key and non-first model, exactly the user's values.
  await keySelect.selectOption('22'); await page.waitForTimeout(250);
  await modelSelect.selectOption('deepseek-flash'); await create();
  await open();
  await field('context_window').locator('input').fill('192000');
  await page.locator('.chip',{hasText:'图片'}).click();
  await field('reasoning_effort').locator('select').selectOption('high');
  await field('temperature').locator('input').fill('0.42');
  await field('tool_timeout_ms').locator('input').fill('150000');
  await save();
  const expected={context:'192000',modalities:['文本','图片'],effort:'high',temperature:'0.42',timeout:'150000'};
  eq('after save: ALL params',await read(),expected);
  const a=await data(); const sid=a.ui.selection.sessionId;
  eq('localStorage selection: non-first key/model',{keyId:a.ui.selection.keyId,model:a.ui.selection.model},{keyId:22,model:'deepseek-flash'});
  eq('localStorage session snapshot', [a.list[sid].model_snapshot.context_window,a.list[sid].model_snapshot.modalities,a.list[sid].model_snapshot.model_params.reasoning_effort],[192000,['text','image'],'high']);
  eq('localStorage parameter draft',a.ui.drafts[JSON.stringify(['22','deepseek-flash',sid])].context_window,192000);
  await send('保存后发消息');
  eq('request really uses high effort',chats.at(-1).reasoning_effort,'high');
  eq('after sending: params not overwritten',await read(),expected);
  const footer=page.locator('.turn-foot').last();
  const footerLayout=()=>footer.evaluate(el=>[...el.children].map(child=>{
    const rect=child.getBoundingClientRect();
    return {name:child.textContent.trim(),center:Math.round(rect.top+rect.height/2),right:rect.right<=el.getBoundingClientRect().right+1};
  }));
  const desktopFooter=await footerLayout();
  eq('desktop footer order',[desktopFooter[0].name,desktopFooter[1].name,desktopFooter[2].name.startsWith('15 tokens')],['复制','删除本轮',true]);
  eq('desktop footer actions and usage share one row',new Set(desktopFooter.map(child=>child.center)).size,1);
  await page.setViewportSize({width:320,height:1000});
  const mobileFooter=await footerLayout();
  eq('narrow footer stays on one row without overflowing',[new Set(mobileFooter.map(child=>child.center)).size,mobileFooter.every(child=>child.right)],[1,true]);
  await page.setViewportSize({width:1440,height:1000});
  const chatMain=page.locator('.main');
  await chatMain.dispatchEvent('wheel',{deltaY:-400});
  await chatMain.dispatchEvent('touchstart');
  eq('wheel or touch without scrolling does not show jump',await page.locator('.jump-latest').count(),0);
  await footer.locator('.copy-btn').click();
  eq('copy reply action',await footer.locator('.copy-btn').textContent(),'已复制');
  eq('copy reply preserves raw markdown text',await page.evaluate(()=>window.__copiedText),'测试回复完成');
  const beforeEnter=chats.length;
  const composer=page.locator('.composer textarea');
  await composer.fill('Enter快捷发送');
  await composer.press('Enter');
  await page.waitForFunction((count)=>window.__chatCount===count+1,beforeEnter);
  await page.waitForFunction(()=>document.querySelector('.composer .btn.primary')?.textContent.trim()==='发送');
  eq('Enter sends without modifier',chats.length,beforeEnter+1);
  const beforeNewline=chats.length;
  await composer.fill('第一行');
  await composer.press('Shift+Enter');
  eq('Shift+Enter inserts newline without sending',[chats.length,await composer.inputValue()],[beforeNewline,'第一行\n']);
  await composer.press('Enter');
  await page.waitForFunction(()=>document.querySelector('.composer .btn.primary')?.textContent.trim()==='发送');
  eq('Enter sends multiline draft',chats.length,beforeNewline+1);
  const beforeIme=chats.length;
  await composer.fill('中文输入法组合输入');
  const imePrevented=await composer.evaluate(el=>{
    const event=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,isComposing:true});
    el.dispatchEvent(event);return event.defaultPrevented;
  });
  eq('IME confirmation Enter is not intercepted',[imePrevented,chats.length,await composer.inputValue()],[false,beforeIme,'中文输入法组合输入']);
  await composer.press('Enter');
  await page.waitForFunction(()=>document.querySelector('.composer .btn.primary')?.textContent.trim()==='发送');
  eq('Enter sends after IME composition ends',chats.length,beforeIme+1);
  const spacer=await page.addStyleTag({content:'.main .wrap::after { content:""; display:block; height:900px; }'});
  await page.waitForFunction(()=>{const el=document.querySelector('.main');return el.scrollHeight>el.clientHeight&&el.scrollHeight-el.scrollTop-el.clientHeight<=2});
  eq('content growing while following keeps bottom without showing jump',await page.locator('.jump-latest').count(),0);
  await page.mouse.move(900, 400);
  await page.mouse.wheel(0, -600);
  await page.locator('.jump-latest').waitFor();
  const previousTop=await chatMain.evaluate(el=>el.scrollTop);
  const beforeScrollSend=chats.length;
  await composer.fill('滚动定位测试');
  await composer.press('Enter');
  await page.waitForFunction((count)=>window.__chatCount===count+1,beforeScrollSend);
  await page.waitForFunction(()=>document.querySelector('.composer .btn.primary')?.textContent.trim()==='发送');
  eq('new reply keeps reader position when scrolled up',await chatMain.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight>160),true);
  eq('new reply does not move the reading position',Math.abs(await chatMain.evaluate(el=>el.scrollTop)-previousTop)<=2,true);
  await page.locator('.jump-latest').click();
  await page.locator('.jump-latest').waitFor({state:'hidden'});
  eq('jump to latest returns to bottom and hides itself',await chatMain.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<=2),true);
  await chatMain.evaluate(el=>el.scrollTop=el.scrollHeight-el.clientHeight-100);
  await page.locator('.jump-latest').waitFor();
  await spacer.evaluate(el=>el.remove());
  await page.locator('.jump-latest').waitFor({state:'hidden'});
  eq('content shrink clamps to bottom without leaving a stale jump',await chatMain.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<=2),true);
  await page.reload(); await wait();
  eq('refresh restores key',await keySelect.inputValue(),'22');
  eq('refresh restores model',await modelSelect.inputValue(),'deepseek-flash');
  eq('refresh restores active session',(await data()).ui.selection.sessionId,sid);
  eq('refresh restores ALL parameters',await read(),expected);
  eq('session list visible',await page.locator('.session-item').count(),1);
  // Second session, separate saved parameter set.
  await create(); const sidB=(await data()).ui.selection.sessionId;
  await open(); await field('context_window').locator('input').fill('96000'); await save();
  await page.locator('.session-item').nth(1).click();
  eq('switch back restores A including execution params',await read(),expected);
  await page.reload();await wait(); eq('refresh after switching A',await read(),expected);
  await page.locator('.session-item').nth(0).click();
  eq('B independent context',(await read()).context,'96000');
  // Model change intentionally clears parameters for the current session.
  await modelSelect.selectOption('alpha'); await page.waitForTimeout(250);
  const reset=await read(); eq('model change clears runtime',[reset.context,reset.modalities],['32000',['文本']]);
  eq('model change clears reasoning',reset.effort,'');
  await page.reload();await wait(); eq('model change remains reset after reload',(await read()).context,'32000');
  await keySelect.selectOption('11');await page.waitForTimeout(250);
  eq('key change clears model parameters',(await read()).context,'');
  await page.reload();await wait();eq('refresh keeps new key',await keySelect.inputValue(),'11');
  eq('key11 has no sessions from key22',await page.locator('.session-item').count(),0);
  // Draft before creating a session.
  await open(); await field('context_window').locator('input').fill('192000');await field('reasoning_effort').locator('select').selectOption('high');await page.locator('.chip',{hasText:'图片'}).click();await save();
  await page.reload();await wait();eq('draft without a session persists',(await read()).context,'192000');
  await create();eq('draft is bound to newly created session',(await read()).context,'192000');
  // Model deleted on server -> fall back + clear old params; key deleted -> first valid key.
  models=['alpha']; await page.reload();await wait();eq('model still valid retained',await modelSelect.inputValue(),'alpha');
  models=['alpha','deepseek-flash'];await page.reload();await wait();
  await modelSelect.selectOption('deepseek-flash');await page.waitForTimeout(200);
  await open();await field('context_window').locator('input').fill('192000');await save();
  models=['alpha'];await page.reload();await wait();
  eq('removed selected model falls back',await modelSelect.inputValue(),'alpha');
  eq('removed model parameters cleared',(await read()).context,'32000');
  keyIds=[22]; await page.reload();await wait();eq('removed key falls back to valid key',await keySelect.inputValue(),'22');
  eq('no cross-key parameter leak',(await read()).context,'');
  // Busy guard: no new session while request still in flight.
  await create(); delay=1000;
  await page.locator('.composer textarea').fill('慢请求');await page.locator('.composer .btn.primary').click();
  const count=await page.locator('.session-item').count();
  await page.locator('.rail-head .icon-btn').click();
  eq('busy guard blocks create',await page.locator('.session-item').count(),count);
  await page.waitForFunction(()=>document.querySelector('.composer .btn.primary')?.textContent.trim()==='发送');
  eq('busy guard releases after success',await keySelect.isDisabled(),false);
  failRequest=true;await send('失败请求');eq('busy guard releases after failure',await keySelect.isDisabled(),false);
  const demo=await browser.newPage({viewport:{width:390,height:900}});
  demo.on('pageerror',e=>errors.push(e.message));
  await demo.goto(`${base}?demo=1`);
  const summary=demo.locator('.activity-summary');
  await summary.waitFor();
  eq('completed activity starts collapsed',await summary.getAttribute('aria-expanded'),'false');
  eq('collapsed header shows factual counts',await summary.locator('.activity-meta').textContent(),'· 模型调用 1 次 · 工具调用 1 次');
  eq('collapsed header does not include reasoning',await summary.textContent().then(text=>text.includes('先查阅')),false);
  const demoMain=demo.locator('.main');
  await demoMain.evaluate(el=>{
    const wrap=el.querySelector('.wrap');
    const padding=parseFloat(getComputedStyle(el).paddingTop)+parseFloat(getComputedStyle(el).paddingBottom);
    const spacer=document.createElement('div');
    spacer.style.height=`${Math.max(0,el.clientHeight-wrap.offsetHeight-padding+56)}px`;
    wrap.append(spacer);
    el.scrollTop=el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
  });
  const scrollMetrics=()=>demoMain.evaluate(el=>({top:el.scrollTop,height:el.scrollHeight,viewport:el.clientHeight}));
  const waitForLayout=()=>demo.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const beforeExpand=await scrollMetrics();
  eq('activity scroll test starts at bottom',beforeExpand.height-beforeExpand.top-beforeExpand.viewport<=2,true);
  await summary.click();
  await waitForLayout();
  const afterExpand=await scrollMetrics();
  eq('expanding at bottom grows content without moving the viewport',[afterExpand.height>beforeExpand.height,afterExpand.top],[true,beforeExpand.top]);
  eq('expanded activity keeps tool and provider usage',[
    await demo.getByRole('button',{name:/web_fetch/}).count(),await demo.locator('.activity-usage').textContent(),
  ],[1,'已上报 Token：958']);
  await demoMain.evaluate(el=>el.scrollTop=16);
  await waitForLayout();
  const readingTop=(await scrollMetrics()).top;
  await demo.getByRole('button',{name:/思考/}).click();
  await waitForLayout();
  eq('reasoning is available in details',await demo.locator('.reasoning-copy').filter({hasText:'先查阅'}).count(),1);
  eq('opening reasoning preserves the reading position',(await scrollMetrics()).top,readingTop);
  await demo.getByRole('button',{name:/web_fetch/}).click();
  await waitForLayout();
  eq('opening tool details preserves the reading position',(await scrollMetrics()).top,readingTop);
  await demo.getByRole('button',{name:'回到最新',exact:false}).click();
  await summary.evaluate(el=>el.click());
  await waitForLayout();
  const afterCollapse=await scrollMetrics();
  eq('collapse only clamps when the old position is out of range',afterCollapse.top,Math.max(0,afterCollapse.height-afterCollapse.viewport));
  await demo.context().addInitScript(()=>{
    window.__clipboardAttempts=0;
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{window.__clipboardAttempts+=1;}}});
  });
  await demo.evaluate(url=>{
    const frame=document.createElement('iframe');
    frame.id='clipboard-test-frame';
    frame.allow="clipboard-write 'none'";
    frame.src=url;
    Object.assign(frame.style,{position:'fixed',inset:'0',width:'100%',height:'100%',zIndex:'999'});
    document.body.append(frame);
  },`${base}?demo=1`);
  const embedded=demo.frameLocator('#clipboard-test-frame');
  const embeddedCopy=embedded.getByRole('button',{name:'复制',exact:true}).first();
  await embeddedCopy.click();
  const manual=embedded.getByRole('dialog',{name:'手动复制回复'});
  const raw=manual.getByRole('textbox',{name:'回复的原始 Markdown'});
  await raw.waitFor();
  eq('iframe policy blocks writes before clipboard API is called',await raw.evaluate(()=>window.__clipboardAttempts),0);
  const selected=await raw.evaluate(el=>({value:el.value,selection:el.value.slice(el.selectionStart,el.selectionEnd)}));
  eq('clipboard restriction offers preselected raw markdown',[selected.value.startsWith('## 版本 2.4'),selected.selection===selected.value],[true,true]);
  await raw.press('Escape');
  await manual.waitFor({state:'hidden'});
  eq('manual copy does not report false success',await embeddedCopy.textContent(),'复制');
  await demo.close();
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new DOMException('Not allowed','NotAllowedError');};});
  await page.getByRole('button',{name:'复制',exact:true}).first().click();
  const rejectedWrite=page.getByRole('dialog',{name:'手动复制回复'});
  await rejectedWrite.waitFor();
  eq('denied clipboard API write also offers manual copy',await rejectedWrite.getByRole('textbox').inputValue(),'测试回复完成');
  await rejectedWrite.getByRole('button',{name:'关闭'}).click();
  await rejectedWrite.waitFor({state:'hidden'});
  eq('no JS errors',errors,[]);

  await browser.close();server.close();console.log(`RESULT ${passes} passed`);
})().catch(e=>{console.error(e);server.close();process.exit(1)});
