const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../../frontend', 'direct-messages.js'), 'utf8');
const wait = () => new Promise(resolve => setTimeout(resolve, 300));
function fixture(route = '/direct/t/t1/') {
  const dom = new JSDOM('<a href="/direct/inbox/"><span id="badge">2</span></a><main><div role="row"><span dir="auto">Here you go</span></div></main>', {
    url: 'https://www.instagram.com' + route, runScripts: 'outside-only'
  });
  const calls = [];
  const win = dom.window;
  win.__TAURI__ = { core: { invoke: async (command, args) => { calls.push({ command, args }); } } };
  win.fetch = async () => ({ url: 'https://www.instagram.com/graphql/query', headers: { get: () => null },
    clone: () => ({ text: async () => JSON.stringify({ thread_id: 't1', items: [{ item_id: 'm1', xma: {
      title_text: 'Here you go', cta_buttons: [{ cta_type: 'xma_web_url', title: 'Download', action_url: 'https://example.com/a' }]
    } }] }) }) });
  let writes = 0;
  const realTimeout = win.setTimeout.bind(win);
  win.setTimeout = (callback, delay) => { writes++; return realTimeout(callback, delay); };
  win.eval(source);
  return { dom, win, calls, timers: () => writes };
}
test('renders only the correct chat link once and opens via native bridge', async () => {
  const f = fixture();
  try {
    await f.win.fetch('/graphql/query'); await wait();
    assert.equal(f.win.document.querySelectorAll('.ignow-dmlink').length, 1);
    f.win.document.querySelector('.ignow-dmlink').click();
    assert(f.calls.some(call => call.command === 'open_external_url' && call.args.url === 'https://example.com/a'));
    await f.win.fetch('/graphql/query'); await wait();
    assert.equal(f.win.document.querySelectorAll('.ignow-dmlink').length, 1);
    const before = f.timers(); await wait(); await wait();
    assert.equal(f.timers(), before, 'enhancement DOM does not self-trigger a scan loop');
    f.win.history.pushState({}, '', '/direct/t/t2/'); await wait();
    assert.equal(f.win.document.querySelectorAll('.ignow-dmlink').length, 0);
  } finally { f.win.dispatchEvent(new f.win.Event('pagehide')); f.dom.window.close(); }
});
test('outer DM scroll fix follows routes and keeps native unread reports deduplicated', async () => {
  const f = fixture('/');
  try {
    assert(!f.win.document.documentElement.classList.contains('ignow-direct-page'));
    f.win.document.getElementById('badge').textContent = '3'; await wait();
    assert.equal(f.calls.filter(call => call.command === 'report_dm_unread').length, 2);
    f.win.document.getElementById('badge').textContent = '3'; await wait();
    assert.equal(f.calls.filter(call => call.command === 'report_dm_unread').length, 2);
    f.win.history.pushState({}, '', '/direct/inbox/'); await wait();
    assert(f.win.document.documentElement.classList.contains('ignow-direct-page'));
    f.win.history.pushState({}, '', '/reels/'); await wait();
    assert(!f.win.document.documentElement.classList.contains('ignow-direct-page'));
    // Outside /direct/, text-node characterData mutations (e.g. Reel timer ticks) must not trigger observer work.
    const before = f.timers();
    const timerText = f.win.document.createTextNode('0:01');
    f.win.document.body.appendChild(timerText);
    await wait();
    const afterAppend = f.timers();
    timerText.data = '0:02';
    await wait();
    assert.equal(f.timers(), afterAppend, 'characterData outside /direct/ must not schedule DM render');
    assert(afterAppend >= before);
  } finally { f.win.dispatchEvent(new f.win.Event('pagehide')); f.dom.window.close(); }
});
test('top-frame guard skips embedded iframe initialization', () => {
  const dom = new JSDOM('<!doctype html><html><body><iframe></iframe></body></html>', {
    url: 'https://www.instagram.com/', runScripts: 'outside-only'
  });
  try {
    const iframeWin = dom.window.document.querySelector('iframe').contentWindow;
    iframeWin.eval(source);
    assert.equal(iframeWin.__ignowDirectMessagesInstalled, undefined);
  } finally { dom.window.close(); }
});
test('DM MutationObserver stays disconnected outside /direct/ once inboxCount is known and re-attaches on /direct/', async () => {
  const dom = new JSDOM('<a href="/direct/inbox/"><span id="badge">2</span></a><main></main>', {
    url: 'https://www.instagram.com/', runScripts: 'outside-only'
  });
  const win = dom.window;
  let timers = 0;
  const realTimeout = win.setTimeout.bind(win);
  win.setTimeout = (cb, delay) => {
    if (delay < 5000) timers++;
    return realTimeout(cb, delay === 5000 ? 15 : delay);
  };
  win.__TAURI__ = { core: { invoke: async () => {} } };
  win.fetch = async () => ({ ok: true, url: 'https://www.instagram.com/api/v1/direct_v2/inbox/?limit=20', headers: { get: () => null }, json: async () => ({ inbox: { unseen_count: 5 } }) });
  try {
    win.eval(source);
    await wait();
    const before = timers;
    const div = win.document.createElement('div');
    div.textContent = 'feed update';
    win.document.querySelector('main').appendChild(div);
    await wait();
    assert.equal(timers, before, 'outside /direct/ with inboxCount known, DOM mutations must not schedule DM render');

    win.history.pushState({}, '', '/direct/t/t1/');
    await wait();
    assert(win.document.documentElement.classList.contains('ignow-direct-page'));
  } finally { win.dispatchEvent(new win.Event('pagehide')); dom.window.close(); }
});
test('DM MutationObserver ignores Note clip modal/button and characterData on /direct/inbox/', async () => {
  const f = fixture('/direct/inbox/');
  try {
    await wait();
    const before = f.timers();
    const noteModal = f.win.document.createElement('div');
    noteModal.className = 'ignow-note-clip-modal';
    const noteText = f.win.document.createTextNode('0:10');
    noteModal.appendChild(noteText);
    f.win.document.body.appendChild(noteModal);
    noteText.data = '0:11';
    const noteBtn = f.win.document.createElement('button');
    noteBtn.className = 'ignow-note-clip-btn';
    noteBtn.textContent = 'Select clip';
    f.win.document.body.appendChild(noteBtn);
    const inboxTyping = f.win.document.createTextNode('typing note');
    f.win.document.body.appendChild(inboxTyping);
    inboxTyping.data = 'typing note!';
    await wait();
    assert.equal(f.timers(), before, 'Note modal, clip button, and inbox characterData must not schedule DM render');
  } finally { f.win.dispatchEvent(new f.win.Event('pagehide')); f.dom.window.close(); }
});
test('transient refreshInbox failure with >9 unread does not downgrade to 9 and fire duplicate notification on recovery', async () => {
  const dom = new JSDOM('<a href="/direct/inbox/"><span id="badge">9+</span></a><main></main>', {
    url: 'https://www.instagram.com/', runScripts: 'outside-only'
  });
  const win = dom.window;
  const reported = [];
  win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        if (cmd === 'report_dm_unread') reported.push(args.count);
      }
    }
  };
  let pollAttempt = 0;
  let releaseFail = null;
  let releaseRecovery = null;
  let onFailDone = null;
  const failReached = new Promise(resolve => { onFailDone = resolve; });
  win.fetch = async () => {
    pollAttempt += 1;
    if (pollAttempt === 1) {
      return { ok: true, url: 'https://www.instagram.com/api/v1/direct_v2/inbox/?limit=20', headers: { get: () => null }, json: async () => ({ inbox: { unseen_count: 12 } }) };
    }
    if (pollAttempt === 2) {
      await new Promise(resolve => { releaseFail = resolve; });
      onFailDone();
      throw new Error('transient network error');
    }
    await new Promise(resolve => { releaseRecovery = resolve; });
    return { ok: true, url: 'https://www.instagram.com/api/v1/direct_v2/inbox/?limit=20', headers: { get: () => null }, json: async () => ({ inbox: { unseen_count: 12 } }) };
  };
  const realTimeout = win.setTimeout.bind(win);
  win.setTimeout = (cb, delay) => realTimeout(cb, delay >= 5000 ? 30 : delay);
  try {
    win.eval(source);
    // Let poll 1 report 12 first
    await new Promise(r => setTimeout(r, 320));
    assert(reported.includes(12), `expected initial uncapped count 12 to be reported, got ${JSON.stringify(reported)}`);
    // Now allow poll 2 to fail transiently and trigger render while badge is "9+"
    if (releaseFail) releaseFail();
    await failReached;
    await new Promise(r => setTimeout(r, 20));
    win.history.pushState({}, '', '/explore/');
    await new Promise(r => setTimeout(r, 320));
    // Now allow poll 3 to recover with 12
    if (releaseRecovery) releaseRecovery();
    await new Promise(r => setTimeout(r, 320));
    const afterTwelve = reported.slice(reported.indexOf(12) + 1);
    assert.deepEqual(afterTwelve, [], `transient error must not downgrade 12 -> 9 or re-report 12 on recovery, got ${JSON.stringify(reported)}`);
  } finally { win.dispatchEvent(new win.Event('pagehide')); dom.window.close(); }
});
test('render() skips DOM querySelectorAll when active thread has zero cached links and supports BFCache pageshow', async () => {
  const f = fixture('/direct/t/t1/');
  try {
    await f.win.fetch('/graphql/query');
    await wait();
    assert.equal(f.win.document.querySelectorAll('.ignow-dmlink').length, 1);

    // Switch to t2 which has zero cached links
    f.win.history.pushState({}, '', '/direct/t/t2/');
    await wait();

    let rowScans = 0;
    const origQsa = f.win.document.querySelectorAll.bind(f.win.document);
    f.win.document.querySelectorAll = sel => {
      if (String(sel).includes('[role="row"]')) rowScans += 1;
      return origQsa(sel);
    };

    const msg = f.win.document.createElement('div');
    msg.setAttribute('role', 'row');
    msg.innerHTML = '<span dir="auto">Plain message</span>';
    f.win.document.querySelector('main').appendChild(msg);
    await wait();
    assert.equal(rowScans, 0, 'render() must skip DOM querySelectorAll when active thread has zero cached links');

    // BFCache: pagehide followed by persisted pageshow re-arms observer cleanly
    const ph = new f.win.Event('pagehide');
    Object.defineProperty(ph, 'persisted', { value: true });
    f.win.dispatchEvent(ph);
    const ps = new f.win.Event('pageshow');
    Object.defineProperty(ps, 'persisted', { value: true });
    f.win.dispatchEvent(ps);
    f.win.history.pushState({}, '', '/direct/t/t1/');
    await wait();
    assert.equal(f.win.document.querySelectorAll('.ignow-dmlink').length, 1, 'persisted pageshow must restore DM observer & rendering');
  } finally { f.win.dispatchEvent(new f.win.Event('pagehide')); f.dom.window.close(); }
});
test('transient refreshInbox failure outside /direct/ re-attaches DOM unread badge observer without waiting for route change', async () => {
  const dom = new JSDOM('<a href="/direct/inbox/"><span id="badge">2</span></a><main></main>', {
    url: 'https://www.instagram.com/', runScripts: 'outside-only'
  });
  const win = dom.window;
  const reported = [];
  win.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        if (cmd === 'report_dm_unread') reported.push(args.count);
      }
    }
  };
  let pollAttempt = 0;
  let releaseFail = null;
  let onFailDone = null;
  const failReached = new Promise(resolve => { onFailDone = resolve; });
  win.fetch = async () => {
    pollAttempt += 1;
    if (pollAttempt === 1) {
      return { ok: true, url: 'https://www.instagram.com/api/v1/direct_v2/inbox/?limit=20', headers: { get: () => null }, json: async () => ({ inbox: { unseen_count: 4 } }) };
    }
    if (pollAttempt === 2) {
      await new Promise(resolve => { releaseFail = resolve; });
      onFailDone();
      throw new Error('transient failure');
    }
    return new Promise(() => {});
  };
  const realTimeout = win.setTimeout.bind(win);
  win.setTimeout = (cb, delay) => realTimeout(cb, delay === 5000 || delay === 30000 ? 25 : delay);
  try {
    win.eval(source);
    // Wait for poll 1 to succeed (disconnecting MutationObserver outside /direct/)
    await new Promise(r => setTimeout(r, 340));
    assert(reported.includes(4), `expected initial poll count 4, got ${JSON.stringify(reported)}`);

    // Now trigger poll 2 failure while staying on `/` (no route change!)
    if (releaseFail) releaseFail();
    await failReached;
    // Allow catch -> schedule() -> render() (250ms debounce) to re-attach observer
    await new Promise(r => setTimeout(r, 320));

    // Mutate badge text on `/` -> re-attached DOM observer must pick it up immediately
    const badge = win.document.getElementById('badge');
    badge.textContent = '7';
    const newSpan = win.document.createElement('span');
    newSpan.textContent = '7';
    badge.replaceWith(newSpan);
    await new Promise(r => setTimeout(r, 320));
    assert(reported.includes(7), `re-attached DOM unread observer must detect badge change to 7 without route change, got ${JSON.stringify(reported)}`);
  } finally { win.dispatchEvent(new win.Event('pagehide')); dom.window.close(); }
});
