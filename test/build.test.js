// Runs against the minified extension in build/, see "npm test".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');

const BUILD = path.join(__dirname, '..', 'build');
const read = file => fs.readFileSync(path.join(BUILD, file), 'utf8');
const readJson = file => JSON.parse(read(file));

const manifest = readJson('manifest.json');
const messages = readJson('_locales/en/messages.json');
const contentScripts = manifest.content_scripts[0].js;
const JQUERY = contentScripts.find(file => file.includes('jquery'));

const ALL_ON = {automaticallyDecryptHints: 'true', logEditorCountWords: 'true', showFriendLogs: 'true'};
const ALL_OFF = {automaticallyDecryptHints: 'false', logEditorCountWords: 'false', showFriendLogs: 'false'};
const DETAIL_PAGE = '<div class="CacheDetailNavigation"></div>';
const EDITOR_PAGE = '<div class="editor-wrapper"></div>';

// Creates a page with a fake chrome API. Scripts share one global scope, like content scripts do.
function createPage(t, html, stored = {}) {
    const dom = new JSDOM(html, {url: 'https://www.geocaching.com/', runScripts: 'outside-only'});
    t.after(() => dom.window.close());
    const context = dom.getInternalVMContext();
    const page = {
        window: dom.window,
        document: dom.window.document,
        stored: {...stored},
        optionsOpened: 0,
        evaluate: code => vm.runInContext(code, context),
        run: (...files) => files.forEach(file => vm.runInContext(read(file), context, {filename: file}))
    };
    dom.window.chrome = {
        runtime: {
            getURL: file => 'chrome-extension://id/' + file,
            openOptionsPage: () => page.optionsOpened++
        },
        i18n: {
            getMessage: key => {
                assert.ok(messages[key], 'missing translation: ' + key);
                return messages[key].message;
            }
        },
        storage: {
            sync: {
                get: (defaults, callback) => {
                    const result = {...defaults, ...page.stored};
                    return callback ? callback(result) : Promise.resolve(result);
                },
                set: (values, callback) => {
                    Object.assign(page.stored, values);
                    callback();
                }
            }
        }
    };
    return page;
}

async function waitFor(condition) {
    for (let i = 0; i < 100; i++) {
        if (condition()) {
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('timed out waiting for: ' + condition);
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const injectedScripts = page => [...page.document.querySelectorAll('script')]
    .map(script => script.src.replace('chrome-extension://id/', ''));

test('all files referenced by the manifest exist', () => {
    const files = [
        manifest.options_page,
        manifest.action.default_popup,
        ...Object.values(manifest.icons),
        ...Object.values(manifest.action.default_icon),
        ...manifest.content_scripts.flatMap(entry => [...entry.js, ...entry.css]),
        ...manifest.web_accessible_resources.flatMap(entry => entry.resources).filter(file => !file.includes('*'))
    ];
    for (const file of files) {
        assert.ok(fs.statSync(path.join(BUILD, file)).size > 0, file + ' is empty');
    }
});

test('locales contain the same keys', () => {
    assert.deepEqual(
        Object.keys(readJson('_locales/de/messages.json')).sort(),
        Object.keys(messages).sort()
    );
});

test('stylesheets keep their rules', () => {
    assert.match(read('css/style.css'), /--gcu-/);
    assert.match(read('css/style.css'), /#friendLogList/);
    assert.match(read('settings/style.css'), /#centeredContainer/);
});

test('detail page: enabled features are injected', async t => {
    const page = createPage(t, DETAIL_PAGE, ALL_ON);
    page.run(...contentScripts);
    await settle();
    const injected = injectedScripts(page);
    assert.deepEqual(injected, ['js/feature/inject/autoDecryptHint.js', 'js/feature/inject/fetchUserToken.js']);
    const accessible = manifest.web_accessible_resources.flatMap(entry => entry.resources);
    injected.forEach(file => assert.ok(accessible.includes(file), file + ' is not web accessible'));
    assert.ok(page.document.getElementById('friendLogList'));
});

test('editor page: word count is injected', async t => {
    const page = createPage(t, EDITOR_PAGE);
    page.run(...contentScripts);
    await settle();
    assert.deepEqual(injectedScripts(page), [JQUERY, 'js/feature/inject/editorCountWords.js']);
});

test('disabled features and unrelated pages inject nothing', async t => {
    for (const [html, stored] of [[DETAIL_PAGE + EDITOR_PAGE, ALL_OFF], ['<p></p>', ALL_ON]]) {
        const page = createPage(t, html, stored);
        page.run(...contentScripts);
        await settle();
        assert.deepEqual(injectedScripts(page), []);
        assert.equal(page.document.getElementById('friendLogList'), null);
    }
});

test('friend logs are loaded with the page token and displayed', async t => {
    const page = createPage(t, DETAIL_PAGE, {...ALL_OFF, showFriendLogs: 'true'});
    page.run(...contentScripts);
    const requests = [];
    const $ = page.window.$;
    $.getJSON = (url, params) => {
        requests.push({url, token: params.tkn});
        return $.Deferred().resolve({
            status: 'success',
            pageInfo: {idx: 1, totalPages: 1},
            data: [{
                LogText: 'Nice cache', Images: [{FileName: 'a.jpg', Name: 'Photo A'}], AvatarImage: '',
                LogTypeImage: '2.png', Visited: '01/01/2026', AccountGuid: 'guid', UserName: 'Alice'
            }]
        });
    };
    await settle();
    page.window.userToken = 'secret';
    page.run('js/feature/inject/fetchUserToken.js');

    await waitFor(() => page.document.querySelector('#friendLogList li'));
    assert.deepEqual(requests, [{url: '/seek/geocache.logbook', token: 'secret'}]);
    assert.equal(page.document.querySelector('.friendName').textContent, 'Alice');
    assert.match(page.document.querySelector('.LogContent').textContent, /Nice cache/);
    assert.match(page.document.querySelector('.log-images-table').textContent, /Photo A/);
    assert.equal(page.document.getElementById('friendLogListSpinner'), null);
});

test('friend logs from all pages are displayed in order', async t => {
    const page = createPage(t, DETAIL_PAGE, {...ALL_OFF, showFriendLogs: 'true'});
    page.run(...contentScripts);
    const $ = page.window.$;
    $.getJSON = (url, params) => $.Deferred().resolve({
        status: 'success',
        pageInfo: {idx: params.idx, totalPages: 3},
        data: [{
            LogText: '', Images: [], AvatarImage: '', LogTypeImage: '2.png', Visited: '',
            AccountGuid: 'guid', UserName: 'Friend ' + params.idx
        }]
    });
    await settle();
    page.window.userToken = 'secret';
    page.run('js/feature/inject/fetchUserToken.js');

    await waitFor(() => page.document.querySelector('#friendLogList li'));
    assert.deepEqual([...page.document.querySelectorAll('.friendName')].map(name => name.textContent),
        ['Friend 1', 'Friend 2', 'Friend 3']);
});

test('friend logs show an error when there is no token', async t => {
    const page = createPage(t, DETAIL_PAGE, {...ALL_OFF, showFriendLogs: 'true'});
    page.run(...contentScripts);
    await waitFor(() => page.document.getElementById('friendLogList')?.textContent
        === messages.friend_log_list_error.message);
});

test('hint is decrypted only if it is not decrypted yet', t => {
    for (const alreadyDecrypted of [false, true]) {
        const page = createPage(t, '<a id="lnkDH"></a><script id="gc-utils-decrypt-hint-script"></script>');
        let clicks = 0;
        page.document.getElementById('lnkDH').addEventListener('click', () => clicks++);
        page.window.hintInitiallyDecrypted = alreadyDecrypted;
        page.run('js/feature/inject/autoDecryptHint.js');
        assert.equal(clicks, alreadyDecrypted ? 0 : 1);
        assert.equal(page.document.getElementById('gc-utils-decrypt-hint-script'), null);
    }
});

test('editor displays the word count', async t => {
    const page = createPage(t, '<div class="rc-md-navigation"><div class="navigation-nav left">' +
        '<div class="button-wrap"></div></div></div><textarea id="gc-md-editor_md">one  two\nthree</textarea>' +
        '<script id="gc-utils-editor-count-words" data-gc-translation-words=" words"></script>');
    page.run(JQUERY, 'js/feature/inject/editorCountWords.js');
    await waitFor(() => page.document.querySelector('.button-wrap').textContent === '3 words');
    assert.equal(page.evaluate('countWords("")'), 0);
    assert.equal(page.evaluate('countWords("  one \\n\\n two  ")'), 2);
});

test('editor page: word count is injected once if the editor is rendered late', async t => {
    const page = createPage(t, '<main></main>');
    page.run(...contentScripts);
    await settle();
    assert.deepEqual(injectedScripts(page), []);

    page.document.querySelector('main').innerHTML = EDITOR_PAGE;
    await settle();
    page.document.querySelector('main').innerHTML += EDITOR_PAGE;
    await settle();
    assert.deepEqual(injectedScripts(page), [JQUERY, 'js/feature/inject/editorCountWords.js']);
});

test('word count survives a toolbar that is rendered late or again', async t => {
    const page = createPage(t, '<main></main>' +
        '<script id="gc-utils-editor-count-words" data-gc-translation-words=" words"></script>');
    page.run(JQUERY, 'js/feature/inject/editorCountWords.js');
    for (const text of ['one two', 'one two three']) {
        page.document.querySelector('main').innerHTML = '<div class="rc-md-navigation visible">' +
            '<div class="navigation-nav left"><div class="button-wrap"></div></div>' +
            '<div class="navigation-nav right"><div class="button-wrap"></div></div></div>' +
            '<textarea id="gc-md-editor_md">' + text + '</textarea>';
        const expected = text.split(' ').length + ' words';
        await waitFor(() => page.document.querySelector('.button-wrap').textContent === expected);
        // still displayed only once after further updates
        await new Promise(resolve => setTimeout(resolve, 1100));
        assert.deepEqual([...page.document.querySelectorAll('.button-wrap')].map(bar => bar.textContent), [expected, '']);
    }
});

test('settings are restored and saved as strings', async t => {
    const page = createPage(t, read('settings/settings.html'), {showFriendLogs: 'false'});
    // run before DOMContentLoaded fires, like the script tag does
    page.run('settings/settings.js');
    const checkbox = id => page.document.getElementById(id);
    await waitFor(() => checkbox('log_editor_count_words').checked);
    assert.equal(checkbox('show_friend_logs').checked, false);
    assert.equal(checkbox('automatically_decrypt_hints').checked, true);
    assert.equal(page.document.getElementById('settings_main_title').textContent, messages.settings_main_title.message);

    checkbox('show_friend_logs').checked = true;
    checkbox('log_editor_count_words').checked = false;
    page.document.getElementById('saveButton').click();
    assert.deepEqual(page.stored,
        {automaticallyDecryptHints: 'true', logEditorCountWords: 'false', showFriendLogs: 'true'});
});

test('popup opens the settings', t => {
    const page = createPage(t, read('popup/popup.html'));
    page.run('popup/popup.js');
    assert.equal(page.optionsOpened, 1);
});
