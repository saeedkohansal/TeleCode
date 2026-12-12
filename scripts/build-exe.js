import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as ResEdit from 'resedit';
import { generateIcon } from './icon.js';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const buildDir = path.join(root, 'build');
const distDir = path.join(root, 'dist');
const bundlePath = path.join(buildDir, 'standalone.mjs');
const configPath = path.join(buildDir, 'sea-config.json');
const iconPath = path.join(buildDir, 'telecode.ico');
const exePath = path.join(distDir, 'TeleCode.exe');
const licenseFiles = ['LICENSE', 'THIRD_PARTY_NOTICES.md', path.join('licenses', 'Node-LICENSE.txt')];

async function copyLicenseFiles() {
  for (const relative of licenseFiles) {
    const source = path.join(root, relative);
    const destination = path.join(distDir, relative);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(source, destination);
  }
}

function versionParts(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return [1, 0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3]), 0];
}

/**
 * Adds the generated icon and TeleCode version strings to the compiled binary.
 * Node's own signing certificate no longer matches after the edit, so the
 * parser runs with ignoreCert; the output is intentionally unsigned, exactly
 * like the rest of the portable build.
 */
async function brandExecutable(version) {
  const [major, minor, patch, revision] = versionParts(version);
  const exe = ResEdit.NtExecutable.from(await fs.readFile(exePath), { ignoreCert: true });
  // Switch from the console subsystem to the Windows GUI subsystem. Explorer
  // then never creates a terminal window for the portable build; the native
  // WinForms dashboard is the only UI. Output for --help/--version/--stop is
  // still inherited when the exe is started from an existing terminal.
  exe.newHeader.optionalHeader.subsystem = 2;
  const res = ResEdit.NtExecutableResource.from(exe);

  const iconFile = ResEdit.Data.IconFile.from(await fs.readFile(iconPath));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const group = groups[0] ?? { id: 1, lang: 1033 };
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    group.id,
    group.lang,
    iconFile.icons.map((item) => item.data),
  );

  const versions = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (versions.length > 0) {
    const info = versions[0];
    const language = info.getAllLanguagesForStringValues()[0] ?? {
      lang: 1033,
      codepage: 1200,
    };
    info.setFileVersion(major, minor, patch, revision, language.lang);
    info.setProductVersion(major, minor, patch, revision, language.lang);
    info.setStringValues(
      { lang: language.lang, codepage: language.codepage },
      {
        CompanyName: 'gilgeekify programming',
        FileDescription: 'TeleCode',
        FileVersion: version,
        InternalName: 'TeleCode',
        LegalCopyright: 'Copyright (c) 2026 Saeed Kohansal (gilgeekify programming)',
        OriginalFilename: 'TeleCode.exe',
        ProductName: 'TeleCode',
        ProductVersion: version,
        Comments: 'Telegram to OpenCode bridge by Saeed Kohansal (gilgeekify programming)',
      },
    );
    info.outputToResourceEntries(res.entries);
  }

  res.outputResource(exe);
  await fs.writeFile(exePath, Buffer.from(exe.generate()));
  return { icons: iconFile.icons.length, group: group.id };
}

async function main() {
  const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const version = packageJson.version;

  await fs.rm(buildDir, { recursive: true, force: true });
  await fs.mkdir(buildDir, { recursive: true });
  await fs.mkdir(distDir, { recursive: true });
  await fs.rm(exePath, { force: true });

  process.stdout.write(`TeleCode ${version}\n`);
  const icon = await generateIcon(iconPath);
  process.stdout.write(`Icon: ${path.relative(root, icon.path)} (${icon.sizes.join(', ')} px)\n`);

  process.stdout.write('Bundling the bridge...\n');
  await build({
    entryPoints: [path.join(root, 'src', 'standalone.js')],
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    legalComments: 'none',
    sourcemap: false,
    logLevel: 'info',
    define: {
      __TELECODE_VERSION__: JSON.stringify(version),
    },
  });

  const bundle = await fs.readFile(bundlePath);
  const buildId = createHash('sha256')
    .update(bundle)
    .update(version)
    .digest('hex')
    .slice(0, 16);
  process.stdout.write(`Bundled script: ${bundle.length.toLocaleString()} bytes\n`);

  await fs.writeFile(
    configPath,
    `${JSON.stringify(
      {
        main: bundlePath,
        mainFormat: 'module',
        output: exePath,
        disableExperimentalSEAWarning: true,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  process.stdout.write('Compiling TeleCode.exe...\n');
  const result = spawnSync(process.execPath, ['--build-sea', configPath], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`node --build-sea exited with code ${result.status}.`);
  }

  process.stdout.write('Adding the icon and version information...\n');
  const branding = await brandExecutable(version);
  await copyLicenseFiles();

  const binary = await fs.readFile(exePath);
  const hash = createHash('sha256').update(binary).digest('hex');
  process.stdout.write(
    [
      '',
      `Built:  ${exePath}`,
      `Size:   ${(binary.length / 1024 / 1024).toFixed(1)} MB`,
      `Icon:   ${branding.icons} images (group ${branding.group})`,
      `Build:  ${buildId}`,
      `SHA256: ${hash}`,
      `License files: ${licenseFiles.join(', ')}`,
      '',
      'The .exe is portable: saving the native setup creates a data folder',
      'next to itself (.env, .state, uploads, logs), then starts the bridge.',
      '',
    ].join('\n'),
  );
}

main().catch((error) => {
  process.stderr.write(`build failed: ${error.stack || error.message}\n`);
  process.exitCode = 1;
});
