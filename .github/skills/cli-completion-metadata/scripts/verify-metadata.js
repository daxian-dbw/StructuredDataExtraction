const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const Ajv = require('../../../../schema/node_modules/ajv');
const schema = require('../../../../schema/cli-command-schema.json');

const ajv = new Ajv({ allErrors: true });
const validate = ajv.compile(schema);
const commandToken = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;
const flagToken = /^(?:--?[^-\s/\\=[\]]|[+/][^\s/\\=[\]])[^\s/\\=[\]]*$/;
const isCompletableFlag = (flag) => flag.startsWith('-') && flag !== '-';
const aliasPatterns = ['Alias', 'Short'].map((field) => new RegExp(schema.$defs.Option.properties[field].items.pattern));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const isCommand = (name) => typeof name === 'string' && commandToken.test(name);
const isInventory = (value) => value && typeof value === 'object' && !Array.isArray(value);
const issueLimit = 12;

function mergeInventories(base, subtrees) {
    assert(isInventory(base), 'Invalid root evidence inventory');
    const merged = new Map(Object.entries(base));
    for (const [prefix, inventory] of subtrees) {
        assert(prefix.split('/').every(isCommand), `Invalid subtree path: ${prefix}`);
        assert(isInventory(inventory) && Object.hasOwn(inventory, '.'), `${prefix}: missing subtree root inventory (".")`);
        for (const [key, command] of Object.entries(inventory)) {
            assert(key === '.' || key.split('/').every(isCommand), `${prefix}: invalid evidence path: ${key}`);
            const fullPath = key === '.' ? prefix : `${prefix}/${key}`;
            assert(!merged.has(fullPath), `Overlapping evidence inventories for: ${fullPath}`);
            merged.set(fullPath, command);
        }
    }
    return Object.fromEntries(merged);
}

function unique(items, predicate, label) {
    assert(Array.isArray(items) && items.every(predicate), `${label}: invalid list`);
    const result = new Set(items);
    assert.equal(result.size, items.length, `${label}: duplicate entries`);
    return result;
}

function compare(actual, expected, label) {
    const missing = [...expected].filter((item) => !actual.has(item));
    const unexpected = [...actual].filter((item) => !expected.has(item));
    assert(!missing.length && !unexpected.length,
        `${label}: missing [${missing.join(', ')}]; unexpected [${unexpected.join(', ')}]`);
}

function verify(directory, inventory) {
    const visited = new Set();
    const expectedFiles = new Set();
    const isFlag = (flag) => typeof flag === 'string' && flagToken.test(flag);
    const isValue = (value) => typeof value === 'string' && value.trim().length > 0;
    const issues = [];
    let issueCount = 0;
    let uncheckedValues = 0;

    function report(message) {
        issueCount++;
        if (issues.length < issueLimit) {
            issues.push(message.length > 360 ? `${message.slice(0, 357)}...` : message);
        }
    }

    function check(action) {
        try {
            return action();
        } catch (error) {
            if (!(error instanceof assert.AssertionError)) throw error;
            report(error.message);
        }
    }

    function checkOptions(metadata, expected, key) {
        const actualGroups = metadata.Options.map(({ Name, Alias, Short, Description, Arguments }) => {
            check(() => assert(Description.trim(), `${key} ${Name}: blank option description`));
            return { flags: [Name, ...(Alias ?? []), ...(Short ?? [])], values: Arguments ?? [] };
        });
        const actualFlags = unique(actualGroups.flatMap(({ flags }) => flags), isFlag, `${key}: metadata flags`);
        assert(Array.isArray(expected?.options), `${key}: missing evidence options`);
        for (const [index, group] of expected.options.entries()) {
            assert(group && Array.isArray(group.flags) && group.flags.length > 0,
                `${key}: invalid evidence group ${index + 1}`);
        }
        const evidenceFlags = unique(expected.options.flatMap(({ flags }) => flags),
            (flag) => flag === '-' || isFlag(flag), `${key}: evidence flags`);
        const expectedFlags = new Set([...evidenceFlags].filter(isCompletableFlag));
        check(() => compare(actualFlags, expectedFlags, `${key}: flags`));
        const groupByFlag = new Map(actualGroups.flatMap((group) => group.flags.map((flag) => [flag, group])));
        for (const group of expected.options) {
            const supported = group.flags.filter(isCompletableFlag);
            if (!supported.length || !supported.every((flag) => actualFlags.has(flag))) continue;
            const firstGroup = groupByFlag.get(supported[0]);
            const grouped = supported.every((flag) => groupByFlag.get(flag) === firstGroup);
            // Spellings that cannot be aliases in the schema can be emitted as standalone Names.
            const standalone = grouped ? [] : supported.filter((flag) => !aliasPatterns.some((pattern) => pattern.test(flag)));
            const remaining = supported.filter((flag) => !standalone.includes(flag));
            const spellings = [...standalone.map((flag) => [flag]), ...(remaining.length ? [remaining] : [])];
            for (const flags of spellings) {
                const first = flags[0];
                const actual = groupByFlag.get(first);
                check(() => {
                    compare(new Set(actual.flags), new Set(flags), `${key} ${first}: alias group`);
                    const actualValues = unique(actual.values, isValue, `${key} ${first}: metadata values`);
                    if (group.values === undefined) {
                        uncheckedValues++;
                    } else {
                        compare(actualValues, unique(group.values, isValue, `${key} ${first}: evidence values`),
                            `${key} ${first}: values`);
                    }
                });
            }
        }
    }

    function checkCommand(folder, key) {
        const file = path.join(folder, `${path.basename(folder)}-cli.json`);
        expectedFiles.add(file);
        if (!Object.hasOwn(inventory, key)) {
            report(`${key}: missing evidence inventory entry`);
            return;
        }
        visited.add(key);
        const expected = inventory[key];
        const expectedChildren = check(() => unique(expected?.subcommands, isCommand, `${key}: evidence children`));

        let metadata;
        try {
            metadata = readJson(file);
        } catch (error) {
            if (error instanceof SyntaxError) {
                report(`${key}: invalid JSON in ${file}: ${error.message}`);
            } else if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
                report(error.message);
            } else {
                throw error;
            }
        }
        if (metadata !== undefined) {
            if (!validate(metadata)) {
                report(`${key}: schema: ${ajv.errorsText(validate.errors)}`);
            } else {
                const children = metadata.Subcommands ?? [];
                const actualChildren = check(() => unique(children.map(({ Name }) => Name),
                    isCommand, `${key}: metadata children`));
                if (actualChildren && expectedChildren) {
                    check(() => compare(actualChildren, expectedChildren, `${key}: subcommands`));
                }
                check(() => assert(children.every(({ Description }) => Description.trim()), `${key}: blank child description`));
                check(() => checkOptions(metadata, expected, key));
            }
        }

        for (const name of expectedChildren ?? []) {
            checkCommand(path.join(folder, name), key === '.' ? name : `${key}/${name}`);
        }
    }

    function checkForStaleFiles(folder) {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            const target = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                checkForStaleFiles(target);
            } else if (entry.name.endsWith('-cli.json') && !expectedFiles.has(target)) {
                report(`Unexpected metadata file: ${target}`);
            }
        }
    }

    const root = path.resolve(directory);
    assert(isInventory(inventory), 'Invalid evidence inventory');
    assert(fs.statSync(root).isDirectory(), `Not a metadata directory: ${root}`);
    checkCommand(root, '.');
    check(() => compare(visited, new Set(Object.keys(inventory)), 'reachable evidence commands'));
    checkForStaleFiles(root);
    if (issues.length) {
        const remaining = issueCount - issues.length;
        const details = issues.map((issue) => `- ${issue}`).join('\n');
        throw new Error(`${issueCount} issue(s):\n${details}${remaining ? `\n... ${remaining} additional issue(s) not shown.` : ''}`);
    }
    return { commands: visited.size, uncheckedValues };
}

function readGitRemoteHelp(child) {
    const args = ['--no-pager', 'remote', ...(child ? [child] : []), '-h'];
    const result = spawnSync('git', args, {
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C', GIT_PAGER: 'cat' },
        timeout: 10000,
    });
    if (result.error) {
        throw result.error;
    }
    assert([0, 129].includes(result.status), `git ${args.join(' ')} failed (exit ${result.status})`);
    return `${result.stdout}\n${result.stderr}`;
}

function gitFlagTokens(text) {
    return [...text.matchAll(/(?:^|[\s[|(,])(--(?:\[no-\])?[a-zA-Z0-9][a-zA-Z0-9-]*|-[a-zA-Z?])(?=$|[\s\]|,)[=<])/g)]
        .map(([, flag]) => flag);
}

function gitFlagSpellings(text) {
    return gitFlagTokens(text).flatMap((token) => token.startsWith('--[no-]')
        ? [token.replace('[no-]', ''), token.replace('[no-]', 'no-')]
        : [token]);
}

function remoteHelp(text, child, parentUsage = []) {
    const command = child ? `git remote ${child}` : 'git remote';
    const lines = text.split(/\r?\n/);
    assert(!lines.some((line) => /^(?:error|fatal):/i.test(line)), `Invalid help for ${command}`);
    const synopsis = [];
    let lineIndex = 0;
    for (; lineIndex < lines.length; lineIndex++) {
        const line = lines[lineIndex];
        if (!line.trim()) {
            if (synopsis.length) break;
            continue;
        }
        const usage = line.match(/^\s*(usage|or):\s+(.+)$/);
        if (usage) {
            const [, kind, content] = usage;
            assert(content === command || content.startsWith(`${command} `), `Unexpected synopsis for ${command}: ${content}`);
            synopsis.push({ kind, tail: content.slice(command.length).trim() });
        } else {
            const previous = synopsis.at(-1);
            assert(previous && /^\s+\S/.test(line), `Unrecognized synopsis line for ${command}: ${line}`);
            previous.tail = `${previous.tail} ${line.trim()}`.trimStart();
        }
    }
    assert(synopsis[0]?.kind === 'usage', `No usable synopsis for ${command}`);

    const childUsage = new Map();
    const scopedUsage = [];
    for (const { kind, tail } of synopsis) {
        if (!child && kind === 'or') {
            const alternative = tail.match(/^((?:\[(?:[^[\]]|\[[^[\]]*\])*\]\s+)*)([a-z][a-z0-9-]*)(?=\s|$)/);
            assert(alternative, `Cannot identify Git remote subcommand in: ${tail}`);
            scopedUsage.push(alternative[1]);
            const name = alternative[2];
            if (!childUsage.has(name)) childUsage.set(name, []);
            childUsage.get(name).push(tail.slice(alternative[0].length));
        } else {
            scopedUsage.push(tail);
        }
    }
    if (!child) assert(childUsage.size, 'No Git remote subcommand alternatives found');

    const options = lines.slice(lineIndex).flatMap((line) => {
        if (!/^\s+-\S/.test(line)) return [];
        const field = line.trim().split(/\s{2,}/, 1)[0];
        const flags = gitFlagTokens(field);
        assert(flags.length, `Unrecognized option in ${command}: ${field}`);
        const enumeration = field.match(/=\(([a-zA-Z0-9-]+(?:\|[a-zA-Z0-9-]+)+)\)/);
        return [
            { flags: flags.map((flag) => flag.replace('[no-]', '')), ...(enumeration && { values: enumeration[1].split('|') }) },
            ...flags.filter((flag) => flag.startsWith('--[no-]'))
                .map((flag) => ({ flags: [flag.replace('[no-]', 'no-')], values: [] })),
        ];
    });
    const tableFlags = new Set(options.flatMap(({ flags }) => flags));
    for (const flag of gitFlagSpellings(scopedUsage.join(' '))) {
        assert(tableFlags.has(flag), `${command}: synopsis flag ${flag} not found in its option table`);
    }
    const missing = [...new Set(gitFlagSpellings(parentUsage.join(' ')))].filter((flag) => !tableFlags.has(flag));
    assert(!missing.length, `${command}: parent synopsis advertises flags missing from child help: ${missing.join(', ')}`);
    return { entry: { subcommands: [...childUsage.keys()], options }, childUsage };
}

function gitRemoteInventory(readHelp = readGitRemoteHelp) {
    const parent = remoteHelp(readHelp());
    const inventory = { '.': parent.entry };
    for (const [child, usage] of parent.childUsage) {
        inventory[child] = remoteHelp(readHelp(child), child, usage).entry;
    }
    return inventory;
}

if (require.main === module) {
    try {
        const [directory, evidence, ...extra] = process.argv.slice(2);
        assert(directory && evidence && (evidence !== '--git-remote' || !extra.length),
            'Usage: node verify-metadata.js <metadata-directory> <inventory.json [--subtree path inventory.json]...|--git-remote>');
        const subtrees = [];
        for (let i = 0; i < extra.length; i += 3) {
            const [mode, prefix, file] = extra.slice(i, i + 3);
            assert(mode === '--subtree' && prefix && file, 'Expected --subtree <command-path> <inventory.json>');
            subtrees.push([prefix, readJson(file)]);
        }
        const inventory = evidence === '--git-remote' ? gitRemoteInventory() : mergeInventories(readJson(evidence), subtrees);
        const { commands, uncheckedValues } = verify(directory, inventory);
        console.log(`Verified ${commands} command file(s) against ${evidence === '--git-remote'
            ? 'installed Git remote help' : 'the evidence inventory'}.`);
        if (uncheckedValues) console.log(`Value lists not verified for ${uncheckedValues} option group(s).`);
    } catch (error) {
        console.error(`Metadata verification failed: ${error.message}`);
        process.exitCode = 1;
    }
}

module.exports = { gitRemoteInventory, mergeInventories, verify };
