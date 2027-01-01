const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { gitRemoteInventory, mergeInventories, verify } = require('./verify-metadata');

const help = {
    '.': `usage: git remote [-v | --verbose]
   or: git remote add [-f] [--mirror=<push|fetch>] <name>
   or: git remote [-v | --verbose] show [-n] <name>
   or: git remote remove <name>
   or: git remote add --mirror=push <name>

    -v, --[no-]verbose    be verbose before the child`,
    add: `usage: git remote add [-f] [--mirror=<push|fetch>] <name>

    -f, --[no-]fetch      fetch the remote branches
    --[no-]mirror[=(push|fetch)]
                         select a mirror mode`,
    show: `usage: git remote show [-n] <name>

    -n                   do not query remote`,
    remove: 'usage: git remote remove <name>',
};

const inventory = () => gitRemoteInventory((child = '.') => help[child]);

const option = (Name, Description, fields = {}) => ({ Name, Description, ...fields });
const metadata = {
    '.': {
        Options: [
            option('--verbose', 'Show details', { Short: ['-v'] }),
            option('--no-verbose', 'Do not show details'),
        ],
        Subcommands: [
            { Name: 'add', Description: 'Add a remote' },
            { Name: 'show', Description: 'Show a remote' },
            { Name: 'remove', Description: 'Remove a remote' },
        ],
    },
    add: { Options: [
        option('--fetch', 'Fetch after adding', { Short: ['-f'] }),
        option('--no-fetch', 'Do not fetch'),
        option('--mirror', 'Set up a mirror', { Arguments: ['fetch', 'push'] }),
        option('--no-mirror', 'Do not set up a mirror'),
    ] },
    show: { Options: [option('-n', 'Do not query remotes')] },
    remove: { Options: [] },
};

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-metadata-'));
    t.after(() => fs.rmSync(root, { recursive: true }));
    const directory = path.join(root, 'git', 'remote');
    const write = (key, data) => {
        const folder = path.join(directory, key);
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, `${path.basename(folder)}-cli.json`), JSON.stringify(data));
    };
    for (const [key, data] of Object.entries(metadata)) write(key, data);
    return { directory, write };
}

test('verifies a mixed parent synopsis and independently checked child option tables', (t) => {
    const { directory } = fixture(t);
    assert.equal(verify(directory, inventory()).commands, 4);
});

test('rejects a schema-valid omission and a child flag assigned to the parent', (t) => {
    const { directory, write } = fixture(t);
    write('.', { ...metadata['.'], Subcommands: metadata['.'].Subcommands.slice(0, 2) });
    assert.throws(() => verify(directory, inventory()), /subcommands: missing \[remove\]/);
    write('.', { ...metadata['.'], Options: [...metadata['.'].Options, metadata.show.Options[0]] });
    assert.throws(() => verify(directory, inventory()), /flags: missing \[\]; unexpected \[-n\]/);
});

test('rejects wrong aliases and enum values even when all flags are present', (t) => {
    const { directory, write } = fixture(t);
    const [fetch, noFetch, mirror, noMirror] = metadata.add.Options;
    write('add', { Options: [{ ...fetch, Short: null }, { ...noFetch, Short: fetch.Short }, mirror, noMirror] });
    assert.throws(() => verify(directory, inventory()), /alias group: missing \[--fetch\]; unexpected \[--no-fetch\]/);
    write('add', { Options: [fetch, noFetch, { ...mirror, Arguments: ['fetch'] }, noMirror] });
    assert.throws(() => verify(directory, inventory()), /values: missing \[push\]/);
});

test('preserves punctuation aliases as standalone names without losing flag coverage', (t) => {
    const { directory, write } = fixture(t);
    const scope = path.join(directory, 'syntax');
    const evidence = { '.': { subcommands: [], options: [{ flags: ['--progress-bar', '-#'], values: [] }] } };
    const progress = option('--progress-bar', 'Show a progress bar');
    write('syntax', { Options: [progress, option('-#', progress.Description)] });
    assert.equal(verify(scope, evidence).commands, 1);
    write('syntax', { Options: [progress] });
    assert.throws(() => verify(scope, evidence), /flags: missing \[-#\]/);
});

test('omits a lone dash while preserving the other login option spellings', (t) => {
    const { directory, write } = fixture(t);
    const scope = path.join(directory, 'syntax');
    const evidence = { '.': { subcommands: [], options: [{ flags: ['-', '-l', '--login'] }] } };
    const login = option('--login', 'Start a login shell', { Short: ['-l'] });
    write('syntax', { Options: [login] });
    assert.equal(verify(scope, evidence).commands, 1);
    write('syntax', { Options: [login, option('-', 'Start a login shell')] });
    assert.throws(() => verify(scope, evidence), /metadata flags: invalid list/);
});

test('omits unsupported slash and plus spellings while verifying supported aliases', (t) => {
    const { directory, write } = fixture(t);
    const scope = path.join(directory, 'syntax');
    const evidence = { '.': { subcommands: [], options: [
        { flags: ['/D', '-d', '+d'], values: ['local', 'remote'] },
        { flags: ['+x'] },
    ] } };
    const directoryOption = option('-d', 'Set the directory', { Arguments: ['local', 'remote'] });
    write('syntax', { Options: [directoryOption] });
    assert.equal(verify(scope, evidence).commands, 1);
    write('syntax', { Options: [directoryOption, option('/D', 'Set the directory'), option('+x', 'Enable the mode')] });
    assert.throws(() => verify(scope, evidence), /flags: missing \[\]; unexpected \[\/D, \+x\]/);
    write('syntax', { Options: [option('-D', 'Set the directory')] });
    assert.throws(() => verify(scope, evidence), /flags: missing \[-d\]; unexpected \[-D\]/);
});

test('requires a file for each advertised child and rejects stale files in the scope', (t) => {
    const { directory, write } = fixture(t);
    fs.unlinkSync(path.join(directory, 'remove', 'remove-cli.json'));
    assert.throws(() => verify(directory, inventory()), /ENOENT.+remove-cli\.json/);
    write('remove', metadata.remove);
    write('old-child', { Options: [] });
    assert.throws(() => verify(directory, inventory()), /Unexpected metadata file:.+old-child-cli\.json/);
});

test('fails closed if Git returns parent help for a child or omits a synopsis flag from the option table', () => {
    assert.throws(() => gitRemoteInventory((child = '.') => child === 'add' ? help['.'] : help[child]),
        /Unexpected synopsis for git remote add/);
    assert.throws(() => gitRemoteInventory((child = '.') => child === 'show' ? 'usage: git remote show [-n]' : help[child]),
        /synopsis flag -n not found in its option table/);
});

test('rejects a child flag advertised only in an alternative in the parent synopsis', () => {
    const mixed = help['.'].replace('git remote add --mirror=push', 'git remote add --tags --mirror=push');
    assert.throws(() => gitRemoteInventory((child = '.') => child === '.' ? mixed : help[child]),
        /git remote add: parent synopsis advertises flags missing from child help: --tags/);
});

test('checks wrapped synopsis flags against the correct child option table', (t) => {
    const { directory } = fixture(t);
    const wrapped = help['.'].replace('show [-n] <name>', 'show\n                 [-n] <name>');
    const readHelp = (child = '.') => child === '.' ? wrapped : help[child];
    assert.equal(verify(directory, gitRemoteInventory(readHelp)).commands, 4);
    const missingOption = (child) => child === 'show' ? 'usage: git remote show <name>' : readHelp(child);
    assert.throws(() => gitRemoteInventory(missingOption),
        /git remote show: parent synopsis advertises flags missing from child help: -n/);
});

test('merges retained inventories from disk and verifies the whole tree', (t) => {
    const { directory, write } = fixture(t);
    const { add, show, ...base } = inventory();
    const details = { subcommands: [], options: [] };
    write('add', { ...metadata.add, Subcommands: [{ Name: 'details', Description: 'Show details' }] });
    write('add/details', { Options: [] });
    const save = (name, data) => {
        const file = path.join(path.dirname(directory), `${name}.json`);
        fs.writeFileSync(file, JSON.stringify(data));
        return file;
    };
    const args = [
        path.join(__dirname, 'verify-metadata.js'), directory, save('base', base),
        '--subtree', 'add', save('add', { '.': { ...add, subcommands: ['details'] } }),
        '--subtree', 'add/details', save('details', { '.': details }),
        '--subtree', 'show', save('show', { '.': show }),
    ];
    const run = (argv) => spawnSync(process.execPath, argv, { encoding: 'utf8' });
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Verified 5 command file/);
    const incomplete = run(args.slice(0, -3));
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stderr, /show: missing evidence inventory entry/);
    assert.throws(() => mergeInventories({ ...base, show }, [['show', { '.': show }]]),
        /Overlapping evidence inventories for: show/);
});

test('reports independent failures together and bounds the diagnostic output', (t) => {
    const { directory, write } = fixture(t);
    fs.writeFileSync(path.join(directory, 'add', 'add-cli.json'), '{invalid');
    write('show', { Options: [] });
    write('remove', { Options: 'not an array' });
    for (let i = 0; i < 15; i++) write(`stale-${i}`, { Options: [] });
    assert.throws(() => verify(directory, inventory()), (error) => {
        assert.match(error.message, /^18 issue\(s\):/);
        assert.match(error.message, /add: invalid JSON/);
        assert.match(error.message, /show: flags: missing \[-n\]/);
        assert.match(error.message, /remove: schema: data\/Options must be array/);
        assert.equal(error.message.split('\n').filter((line) => line.startsWith('- ')).length, 12);
        assert.match(error.message, /6 additional issue\(s\) not shown/);
        return true;
    });
});
