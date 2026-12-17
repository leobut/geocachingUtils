// Builds the extension from source/ into build/.
//   node build.mjs        minified, plus the release zip
//   node build.mjs --dev  plain copy for local development
import fs from 'node:fs';
import path from 'node:path';
import {transform} from 'esbuild';
import {zipSync} from 'fflate';

const SOURCE = 'source';
const BUILD = 'build';
const dev = process.argv.includes('--dev');

async function minify(file, content) {
    const extension = path.extname(file);
    if (extension === '.json') {
        return JSON.stringify(JSON.parse(content.toString()));
    }
    if ((extension === '.js' || extension === '.css') && !file.includes('.min.')) {
        // Files are transformed one by one, not bundled: content scripts share their top-level names.
        const result = await transform(content.toString(), {
            loader: extension.slice(1),
            sourcefile: file,
            minify: true,
            charset: 'utf8'
        });
        return result.code;
    }
    return content;
}

const oldZips = fs.readdirSync('.').filter(file => /^GeocachingUtils_.*\.zip$/.test(file));
[BUILD, ...oldZips].forEach(file => fs.rmSync(file, {recursive: true, force: true}));

const files = fs.readdirSync(SOURCE, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile() && !entry.name.endsWith('Raw.png'))
    .map(entry => path.relative(SOURCE, path.join(entry.parentPath, entry.name)))
    .sort();

const zipEntries = {};
for (const file of files) {
    const original = fs.readFileSync(path.join(SOURCE, file));
    const content = Buffer.from(dev ? original : await minify(file, original));
    const target = path.join(BUILD, file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, content);
    zipEntries[target.replaceAll(path.sep, '/')] = content;
}
console.log(`Built ${files.length} files into ${BUILD}/`);

if (!dev) {
    const {version} = JSON.parse(fs.readFileSync(path.join(SOURCE, 'manifest.json'), 'utf8'));
    const archive = `GeocachingUtils_${version}.zip`;
    fs.writeFileSync(archive, zipSync(zipEntries, {level: 9}));
    console.log(`Created ${archive}`);
}
