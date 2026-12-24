// One list of app features, tested on every platform. Each platform's test file runs all of them with its own
// profile: that system's real tool output, paths and ways to build a fixture. The assertions live here once, so
// macOS, Windows and Linux are held to the same behavior. A new feature goes in FEATURES and every platform
// profile must supply what it needs; TypeScript and platform-parity.test.ts refuse a platform that skips one.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { link, lstat, mkdtemp, mkdir, open, readdir, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep, posix, win32 } from 'node:path';
import { classifyMounted, classifyVolume, onCameraCard, validateDestination, type MountedVolume } from '../platform/volumes';
import { CameraDeleteRefused, useCameraCheck } from '../core/camera-guard';
import { deleteOriginals } from '../core/originals';
import { FileIdentity } from '../core/file-identity';
import { importOperation } from '../run-policy';
import { cameraCapacity, cameraOf, cameraSourcesFrom } from '../platform/camera-bridge';
import { DIRECTORY_SYNC_SUPPORTED, digest, linkRefused, pathKey, posixRelative, syncDirectory, syncFile } from '../core/paths';
import { EtaTracker, localDrives } from '../eta';
import { configureHostKey, ensureStore, hostKeyConfigured, openV5, storeFolder, storeFor, storeIdentity, storesFor } from '../core/app-store';
import { otherComputer } from './fixtures/other-computer';
import { getOrganizationRecovery, listedOnce, undoOrganization } from '../core/recovery';
import { randomUUID } from 'node:crypto';
import { evaluateRoutes } from '../core/folder-rules';
import { appleDoubleCleaner, configureOrganizationRecovery, execute, executeReorganization, plan } from '../core/index';
import { destinationParts } from '../core/allocation';
import { otherFilesPlace, otherFilesRoot } from '../core/other-files';
import { portableName, portablePath } from '../folder-template';
import type { InventoryFile } from '../shared';
import { checkFileSizes, driveFormat, FAT32_MAX_FILE_BYTES, nativeAccess, type Access, type DriveFormat } from '../core/drive-formats';
import { probeDestination } from '../platform/destination-probe';
import { denyWrite, allowWrite, ownTemporaryFolder, unixPermissions } from './fixtures/os';
import { inventory } from '../core/inventory';
import { registerListedSource, LISTED_PARENT } from '../platform/source-fs';
import { createHash } from 'node:crypto';
import { recordPartial, IMPORTS, STAGING } from '../core/import-recovery';
import { cleanResidue, findRunResidue } from '../core/residue';
import { runTrace } from '../core/run-trace';
import { withJob } from '../logger';
import { ConflictBook } from '../name-conflicts';
import { applyConflictChoices, nameOnDisk } from '../core/name-conflicts';
import { openCatalog } from '../catalog/store';
import { CatalogCoordinator, bindLibrary } from '../catalog/coordinator';
import { resolveCatalogFile } from '../catalog/access';
import { collectDragFiles } from '../core/file-drag';
import { previewThumbnail, systemDecoders, type NativeDecoder } from '../platform/thumbnails';
import { PREVIEW_SIZES, type Thumbnail } from '../shared';
import { deflateSync, crc32 } from 'node:zlib';
import { activityTargets, type DriveSampler } from '../platform/drive-activity';
import type { StorageMedia } from '../core/storage-media';

export type Platform = 'darwin' | 'win32' | 'linux';
export interface PlatformProfile {
  platform: Platform;
  /** This system's drive tool output, parsed by its adapter: [an SD card, an external SSD destination]. */
  volumes(): MountedVolume[];
  /** Names people should see for those two drives. */
  driveNames: [card: string, ssd: string];
  /** What those two drives are (their medium), as this system reports them. */
  driveMedia: [card: StorageMedia, ssd: StorageMedia];
  /** This system's drive tool output for other media, parsed by its adapter: a CFexpress Type B reader, a microSD
   * reader, a USB flash drive, a DVD and a floppy disk, in that order. */
  otherMedia(): MountedVolume[];
  /** This system's kind of folder link: a symbolic link, or a junction on Windows (no Developer Mode needed). */
  link(target: string, at: string): Promise<void>;
  /** navigator.platform in this system's app window, and how a USB camera named "Z f" reads there. */
  navigatorPlatform: string;
  cameraPlace: string;
  /** The folder a USB camera's files are read under while it is imported (platform/source-fs): it exists nowhere on disk. */
  cameraFolder: string;
  /** Whether the system can flush a folder's entries to disk. */
  folderFlush: boolean;
  /** The error this system gives for a hard link on a filesystem without them (exFAT): publishing must then copy. */
  noHardLinkError: string;
  /** Whether a folder's unchanged identity (inode, modified and change time) proves its names unchanged. */
  folderKeyProvesNames: boolean;
  /** Whether file names match whatever their case (".ds_store" is ".DS_Store"). */
  namesIgnoreCase: boolean;
  /** How a file's path reads in a drop this system's apps (Lightroom Classic, the file manager) receive. */
  dropPath: RegExp;
  /** The file system of the computer's own disk as the adapter names it (NTFS, APFS, ext4): it has hard links, so files publish by linking. */
  systemDisk: string;
  /** exFAT destinations are written directly, each file checked in place (macOS, core/paths directCapable); elsewhere staged, then published by copying. */
  exfatDirect: boolean;
  /** A drive's root as this system reports it (the base of its records), and the identity a store keeps for it. */
  recordsDrive: { dev: bigint; ino: bigint; identity: string };
  /** This system's drive tool output for drives in each format people bring, and what this system can do with each one. */
  formats: { volumes(): MountedVolume[]; expect: { format: DriveFormat; access: Access; readOnly?: boolean }[] };
  /** A library on an external drive as this system names it and its other-files folder beside it; a library that is a drive's
   * own top folder (nothing beside it is on that drive) and its other-files folder inside it. */
  otherFiles: { library: string; beside: string; top: string; inside: string };
  /** Files and folders under `root` held open right now, found the way this system can: exclusive opens on Windows
   * (what another program needs to rename or delete), lsof on macOS, this process's /proc descriptors on Linux. */
  heldOpen(root: string): Promise<string[]>;
  /** Who makes preview pictures: macOS's own sips and Quick Look (photos, RAW and video posters), Windows's shell
   * thumbnailer through the app's decoder (photos, installed RAW codecs and posters), or on Linux the app's decoder for JPEG/PNG only. */
  previews: { photos: 'system' | 'shell' | 'image'; posters: boolean;
    /** The system's real decoding for pictures that are measured: `native`, the app's decoder where this system needs one
     * and a test can run it, or why it cannot (Electron's nativeImage exists only inside the app). */
    measured: { native?: NativeDecoder } | { skip: string } };
  /** The drive activity meter: the disk names this system's counters give the card and the SSD, and a sampler over
   * two recorded readings of its own counters (ioreg on macOS, PhysicalDisk through CIM on Windows, /proc/diskstats
   * on Linux), the card read or written between them. */
  driveActivity: { disks: [card: string[], ssd: string[]]; sampler(now: () => number): DriveSampler };
}

/** Features that need this system's real filesystem run only there (elsewhere they skip, saying why); the rest
 * use recorded tool output and run on any system. */
const onNative = (profile: PlatformProfile, t: TestContext) => {
  if (process.platform === profile.platform) return true;
  t.skip(`needs a ${profile.platform} filesystem`); return false;
};
/** A real grayscale PNG of `width`×`height` with detail in it (no flat colour a decoder could shortcut). */
const png = (width: number, height: number) => {
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 0;
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows[y * (width + 1) + 1 + x] = (x ^ y) & 255;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
};
/** The longer side of a preview's JPEG, read from its frame header. */
const longerSide = (picture: Thumbnail) => {
  assert.ok(picture.src?.startsWith('data:image/jpeg;base64,'), `a JPEG picture (${picture.via})`);
  const jpeg = Buffer.from(picture.src!.slice(picture.src!.indexOf(',') + 1), 'base64');
  for (let at = 2; at + 9 < jpeg.length;) {
    if (jpeg[at] !== 0xff) break;
    const marker = jpeg[at + 1]!;
    if (marker === 0xff) { at++; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return Math.max(jpeg.readUInt16BE(at + 5), jpeg.readUInt16BE(at + 7));
    at += 2 + jpeg.readUInt16BE(at + 2);
  }
  assert.fail('the JPEG has a frame header');
};

export const FEATURES: Record<string, (profile: PlatformProfile, t: TestContext) => void | Promise<void>> = {
  'drive activity: a drive in use shows its speed, read from this system\'s own disk counters': async profile => {
    const [card, ssd] = profile.volumes();
    const targets = activityTargets(profile.volumes(), [{ id: 'card', path: card!.path, transport: 'storage' }, { id: 'cam', path: '', transport: 'camera' }], [{ path: ssd!.path, available: true }], profile.platform);
    assert.deepEqual(targets, { card: profile.driveActivity.disks[0], [ssd!.path]: profile.driveActivity.disks[1] }, 'each drive by this system\'s disk name; a camera has none');
    let clock = 0;
    const sampler = profile.driveActivity.sampler(() => clock);
    sampler.setTargets(targets);
    assert.deepEqual(await sampler.sample(), {}, 'one reading gives no rate yet');
    clock += 1000;
    const activity = (await sampler.sample())['card'];
    assert.ok(activity, 'the card has activity after a second reading');
    assert.ok(activity.readBps + activity.writeBps > 0, 'bytes moved');
    assert.ok(activity.utilization >= 0 && activity.utilization <= 100);
    assert.deepEqual(activity.history, [activity.utilization]);
  },
  'drive media: a card by its type, a USB stick, an external disk, a disc and a floppy, each told apart': profile => {
    assert.deepEqual(profile.volumes().map(volume => volume.media), profile.driveMedia);
    const other = profile.otherMedia();
    assert.deepEqual(other.map(volume => volume.media), ['cfexpress-b', 'microsd', 'usb-drive', 'optical', 'floppy']);
    // A disc and a floppy are removable sources like a card.
    for (const volume of other.slice(3)) assert.equal(classifyVolume(volume, []).source, true, volume.path);
  },
  'drive detection: a camera card is a source, an external SSD is a destination': profile => {
    const [card, ssd] = profile.volumes();
    assert.equal(classifyVolume(card!, ['DCIM']).source, true, 'card is a source');
    assert.equal(classifyVolume(ssd!, []).source, false, 'SSD is not a source');
    assert.equal(card!.removable, true);
    assert.deepEqual([card!.name, ssd!.name], profile.driveNames);
    for (const volume of [card!, ssd!]) { assert.ok((volume.total ?? 0) > 0, 'capacity'); assert.ok((volume.free ?? -1) >= 0, 'free space'); }
  },
  'destination: a camera card reached through a folder link is refused': async (profile, t) => {
    if (!onNative(profile, t)) return;
    {
      const root = await mkdtemp(join(tmpdir(), 'feature-link-'));
      try {
        const card = join(root, 'card'); await mkdir(join(card, 'DCIM'), { recursive: true });
        await profile.link(card, join(root, 'alias'));
        await assert.rejects(validateDestination(join(root, 'alias', 'nested'), [{ id: 'card', name: 'Card', path: card, transport: 'storage', camera: true }]), /source|camera|card/i);
        await validateDestination(join(root, 'backup'), []);
      } finally { await rm(root, { recursive: true, force: true }); }
    }
  },
  'never deleting on a camera: a card is camera media, and nothing on it is deleted, also through a folder link': async (profile, t) => {
    // This system's card is a camera import (Remove confirmed duplicates never deletes there); the SSD's folders are drive transfers.
    const [card, ssd] = profile.volumes();
    assert.equal(importOperation({ transport: 'storage', camera: classifyVolume(card!, ['DCIM']).camera }, false), 'camera');
    assert.equal(importOperation({ transport: 'folder' }, classifyVolume(ssd!, []).source), 'drive');
    if (!onNative(profile, t)) return;
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-camera-delete-')));
    try {
      // Two drives mounted here: a card holding a camera's folders (as a card reader shows one) and an external disk.
      const cardRoot = join(root, 'card'), diskRoot = join(root, 'disk'), backup = join(root, 'backup');
      for (const folder of [join(cardRoot, 'DCIM', '100CANON'), join(diskRoot, 'Photos'), backup]) await mkdir(folder, { recursive: true });
      const volumes: MountedVolume[] = [{ path: cardRoot, name: 'Card', external: true, removable: false }, { path: diskRoot, name: 'Disk', external: true, removable: false }];
      const check = (folder: string) => onCameraCard(folder, { volumes: async () => volumes, classify: volume => classifyMounted(volume, { cache: new Map() }) });
      assert.equal(await check(join(cardRoot, 'DCIM')), true, 'the card, by its camera folders');
      assert.equal(await check(join(diskRoot, 'Photos')), false);
      await profile.link(join(cardRoot, 'DCIM'), join(diskRoot, 'Linked card'));
      const restore = useCameraCheck(check);
      try {
        const verified = async (file: string) => { await writeFile(file, 'same bytes'); const copy = join(backup, `${randomUUID()}.JPG`); await writeFile(copy, 'same bytes'); return { source: file, size: 10, sha256: await digest(file), destinations: [copy] }; };
        const onCard = await verified(join(cardRoot, 'DCIM', '100CANON', 'A.JPG')), onDisk = await verified(join(diskRoot, 'Photos', 'B.JPG'));
        for (const purpose of ['originals', 'duplicates'] as const) {
          await assert.rejects(deleteOriginals(cardRoot, [onCard], { purpose }), CameraDeleteRefused, `${purpose} on the card`);
          await assert.rejects(deleteOriginals(join(diskRoot, 'Linked card'), [{ ...onCard, source: join(diskRoot, 'Linked card', '100CANON', 'A.JPG') }], { purpose }), CameraDeleteRefused, `${purpose} through a folder link`);
        }
        assert.equal(await readFile(onCard.source, 'utf8'), 'same bytes', 'the card keeps its file');
        assert.equal((await deleteOriginals(join(diskRoot, 'Photos'), [onDisk], { purpose: 'duplicates' })).deleted.length, 1, 'a duplicate on the disk is deleted');
      } finally { restore(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'the library is never deleted as its own source: one file by two paths is kept, a separate copy on another of this system\'s disks is not': async (profile, t) => {
    // The two drives as this system lists them, each file with its drive's device number; a network share is not listed, and its path falls to no drive.
    const [card, ssd] = profile.volumes(), drives = [card!, ssd!];
    const identity = new FileIdentity(async () => drives, async root => BigInt(drives.findIndex(drive => drive.path === root) + 1));
    const looked = (path: string, dev: bigint, ino: bigint) => ({ path, stat: { dev, ino, size: 9n, mtimeNs: 1n, ctimeNs: 1n } });
    const paths = profile.platform === 'win32' ? win32 : posix, copy = looked(paths.join(ssd!.path, 'photobackup', 'A.JPG'), 2n, 40n);
    if (paths.sep === sep) {
      assert.equal(await identity.separate(looked(paths.join(card!.path, 'A.JPG'), 1n, 40n), copy), true, 'two of its disks, even with one file number');
      assert.equal(await identity.separate(looked(paths.join(ssd!.path, 'photobackup', 'A.JPG'), 9n, 41n), copy), false, 'a mount that is not a listed disk');
    }
    if (!onNative(profile, t)) return;
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-library-source-')));
    try {
      // The system's own drive list and numbers. A hard link is the one second path to a file that needs no rights on every system.
      const source = join(root, 'source'), library = join(root, 'library');
      await mkdir(source); await mkdir(library);
      await writeFile(join(library, 'A.JPG'), 'same bytes'); await link(join(library, 'A.JPG'), join(source, 'A.JPG'));
      await writeFile(join(library, 'B.JPG'), 'same bytes'); await writeFile(join(source, 'B.JPG'), 'same bytes');
      const files = await Promise.all(['A.JPG', 'B.JPG'].map(async name => ({ source: join(source, name), size: 10, sha256: await digest(join(source, name)), destinations: [join(library, name)] })));
      const result = await deleteOriginals(source, files, { purpose: 'duplicates' });
      assert.deepEqual([result.deleted.map(item => item.source), result.kept], [[join(source, 'B.JPG')], [{ source: join(source, 'A.JPG'), reason: 'not-separate' }]]);
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'durable writes: copies and folders are flushed the way the system allows': async (profile, t) => {
    if (!onNative(profile, t)) return;
    assert.equal(DIRECTORY_SYNC_SUPPORTED, profile.folderFlush);
    {
      const root = await mkdtemp(join(tmpdir(), 'feature-sync-'));
      try {
        const file = join(root, 'A.JPG'); await writeFile(file, 'jpeg');
        await syncFile(file);
        await syncDirectory(root);
        await assert.rejects(syncDirectory(file), /Directory synchronization failed/);
      } finally { await rm(root, { recursive: true, force: true }); }
    }
  },
  'records: relative paths are stored with "/" on every system': () => {
    const root = join(tmpdir(), 'library');
    assert.equal(posixRelative(root, join(root, '2026', '202610', 'NIKON Z f', 'DSC_0001.NEF')), '2026/202610/NIKON Z f/DSC_0001.NEF');
  },
  'records: a store made on another system opens here, and each system keeps its own identity of the drive': async profile => {
    // docs/shared-records.md: the same drive is /Volumes/A006 on a Mac and I:\ on a PC, with different file identities.
    if (!hostKeyConfigured()) configureHostKey('fixture-only-host-recovery-secret-32bytes');
    assert.equal(storeIdentity(profile.recordsDrive, profile.platform), profile.recordsDrive.identity);
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-records-')));
    try {
      const here = await lstat(root, { bigint: true }), other = otherComputer(profile.platform);
      // As that system wrote it: the drive under its own path, and its own identity of the folder (this folder's, when it is this system).
      const identity = profile.platform === process.platform ? storeIdentity(here) : profile.recordsDrive.identity;
      await mkdir(join(root, 'Photo Importer Data'));
      await writeFile(join(root, 'Photo Importer Data', 'store.json'), JSON.stringify(other.storeRecord(profile.volumes()[1]!.path, identity)));
      assert.deepEqual((await storesFor(root)).map(store => store.verified), [true]);
      assert.equal(openV5('receipt', other.seal('receipt', { op: 'close', rid: 'written-there' })).op, 'close', 'its records verify here');
      assert.equal((await ensureStore(root)).joined, true);
      const record = JSON.parse(await readFile(join(root, 'Photo Importer Data', 'store.json'), 'utf8'));
      assert.equal(record.identities[profile.platform], identity, 'that system keeps its identity');
      assert.equal(record.identities[process.platform], storeIdentity(here));
      assert.equal(record.base, root);
      assert.deepEqual((await storesFor(root)).map(store => [store.verified, store.joined]), [[true, true]]);
      // Its journal names the library under its own path for the drive: listed here as recorded there, never acted on.
      const library = join(root, 'photobackup'), id = randomUUID();
      const recordedRoot = profile.volumes()[1]!.path.replace(/[\\/]+$/, '') + (profile.platform === 'win32' ? '\\' : '/') + 'photobackup';
      await mkdir(library); await mkdir(join(root, 'Photo Importer Data', 'Organizations', id), { recursive: true });
      await writeFile(join(root, 'Photo Importer Data', 'Organizations', id, 'journal.jsonl'), other.line('organization', { id, root: recordedRoot }) + '\n');
      const jobs = await getOrganizationRecovery(library);
      assert.deepEqual(jobs.map(job => [job.id, job.recordedElsewhere, job.undoable, job.finalizable]), [[id, recordedRoot, false, false]]);
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'records: journals a computer the drive does not list yet wrote are notes, each listed once for the whole drive': async profile => {
    // docs/shared-records.md: an earlier version on that system made the store; this computer cannot verify its journals until it joins.
    if (!hostKeyConfigured()) configureHostKey('fixture-only-host-recovery-secret-32bytes');
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-unlisted-')));
    try {
      const other = otherComputer(profile.platform), drive = profile.volumes()[1]!.path.replace(/[\\/]+$/, ''), native = profile.platform === 'win32' ? '\\' : '/';
      const data = join(root, 'Photo Importer Data');
      await mkdir(data);
      await writeFile(join(data, 'store.json'), JSON.stringify(other.legacyStoreRecord(profile.volumes()[1]!.path, '1:18')));
      const libraries = ['photobackup', 'videobackup'], ids = libraries.map(() => randomUUID());
      for (const [index, library] of libraries.entries()) {
        await mkdir(join(root, library));
        await mkdir(join(data, 'Organizations', ids[index]!), { recursive: true });
        await writeFile(join(data, 'Organizations', ids[index]!, 'journal.jsonl'), other.line('organization', { id: ids[index], root: drive + native + library }) + '\n');
      }
      // Both backup folders read the one store at the drive's base: each journal is listed once, under its own folder, as a note.
      const jobs = listedOnce((await Promise.all(libraries.map(library => getOrganizationRecovery(join(root, library))))).flat());
      assert.deepEqual(jobs.map(job => [job.id, job.root, job.error, job.recordedOn?.system, job.recordedOn?.place, job.undoable, job.finalizable]).sort(),
        libraries.map((library, index) => [ids[index], join(root, library), undefined, profile.platform, drive + native + library, false, false]).sort());
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'library names: every name a library writes is valid on macOS, Windows and Linux, so the drive can move between them': async (profile, t) => {
    // A name another system refuses is changed; a valid one, whatever its Unicode form, never is.
    const fixed: Record<string, string> = { 'CON.txt': '_CON.txt', 'aux': '_aux', 'nul.tar.gz': '_nul.tar.gz', 'COM1.JPG': '_COM1.JPG', 'a:b?.zip': 'a-b-.zip', 'notes. ': 'notes', 'pipe|star*.txt': 'pipe-star-.txt', '...': '_' };
    for (const [name, portable] of Object.entries(fixed)) assert.equal(portableName(name), portable, name);
    for (const name of ['DSC_0001.NEF', 'JPG的替身', 'Café.jpg', 'Café.jpg', 'CONSOLE.txt', '.hidden']) assert.equal(portableName(name), name);
    const native = profile.platform === 'win32' ? '\\' : '/';
    assert.equal(portablePath(['Unknown files', 'old.', 'CON.txt'].join(native), native), ['Unknown files', 'old', '_CON.txt'].join(native));
    // On macOS and Linux a "\" is part of a name, which Windows would read as a folder: it is replaced.
    if (profile.platform !== 'win32') assert.equal(portablePath('Unknown files/a\\b.txt', '/'), 'Unknown files/a-b.txt');
    // Routing applies it to every file it files, photos and other files alike, with "/" in what is stored.
    const card = join(tmpdir(), 'card'), when = new Date(2026, 9, 25, 12);
    const listed: InventoryFile[] = ['CON.ARW', 'a:b.zip', 'trailing. '].map(name => ({ path: join(card, name), relative: name, size: 1, kind: name.endsWith('.ARW') ? 'RAW' : 'Other', included: true }));
    const routes = evaluateRoutes({ sourceRoot: card, files: listed, metadata: new Map([[listed[0]!.path, { fields: {}, camera: 'ILCE-7M4', date: '2026-10-25T10:00:00' }]]), mtimes: new Map(listed.map(file => [file.path, when])), options: { template: '{year}/{yyyymm}/{camera}', layout: 'flat', unknownRules: {} } });
    assert.deepEqual(routes.map(route => `${route.root}:${route.relative!.split(sep).join('/')}`), ['photos:2026/202610/ILCE-7M4/_CON.ARW', 'other:Other files/2026/202610/a-b.zip', 'other:Other files/2026/202610/trailing']);
    if (!onNative(profile, t)) return;
    // Names that differ only by case are one name on macOS and Windows: a library never holds both, on any system.
    configureOrganizationRecovery('fixture-only-host-recovery-secret-32bytes');
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-names-')));
    try {
      const source = join(root, 'card'), library = join(root, 'photobackup'), put = async (file: string, text: string) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text); await utimes(file, when, when); };
      await put(join(library, '2026', '202610', 'ILCE-7M4', 'DSC00003.JPG'), 'same');
      await put(join(source, 'A', 'dsc00003.jpg'), 'same'); await put(join(source, 'B', 'IMG_0001.JPG'), 'first'); await put(join(source, 'C', 'img_0001.jpg'), 'second');
      const metadata = async () => ({ fields: {}, camera: 'ILCE-7M4', date: '2026-10-25T10:00:00' });
      const { plans } = await plan(source, [library], { backup: false, everyFile: true, template: '{year}/{yyyymm}/{camera}', layout: 'flat', unknownRules: {} }, metadata);
      assert.deepEqual((await execute(plans[0]!)).errors, []);
      const written = (await readdir(library, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() && !entry.parentPath.includes('Photo Importer Data')).map(entry => posixRelative(library, join(entry.parentPath, entry.name)));
      const folders = Map.groupBy(written, file => pathKey(file));
      assert.ok([...folders.values()].every(group => group.length === 1), `no two names differ by case alone: ${written.join(', ')}`);
      assert.ok(written.includes('2026/202610/ILCE-7M4/DSC00003.JPG') && !written.some(file => file.endsWith('dsc00003.jpg')), 'the same photo under another case is already there');
      const copies = await Promise.all(written.filter(file => /img_0001\.jpg$/i.test(file)).map(file => readFile(join(library, file), 'utf8')));
      assert.deepEqual(copies.sort(), ['first', 'second'], 'both photos are kept, one as a conflict');
      assert.ok(written.every(file => !file.includes('\\') && file === relative(library, join(library, file)).split(sep).join('/')));
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'same-name conflicts: a photo already in the library under its name, in any case, is one conflict; Keep both never adds a name of another case and Overwrite keeps the name the library has': async (profile, t) => {
    if (!onNative(profile, t)) return;
    configureOrganizationRecovery('fixture-only-host-recovery-secret-32bytes');
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-conflicts-')));
    try {
      const when = new Date(2026, 9, 25, 12), source = join(root, 'card'), library = join(root, 'photobackup'), folder = join(library, '2026', '202610', 'ILCE-7M4');
      const put = async (file: string, text: string) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text); await utimes(file, when, when); };
      // The library holds DSC00003.JPG; the card has the same photo as dsc00003.jpg, and another photo named DSC00004.JPG
      // where the library holds dsc00004.jpg with other bytes. macOS and Windows read each pair as one name; Linux tells
      // them apart, and the app treats them as one name there too (caseVariant), so the drive can move between systems.
      await put(join(folder, 'DSC00003.JPG'), 'same'); await put(join(folder, 'dsc00004.jpg'), 'library'); await put(join(folder, 'DSC00005.JPG'), 'replaced');
      await put(join(source, 'DCIM', 'dsc00003.jpg'), 'same'); await put(join(source, 'DCIM', 'DSC00004.JPG'), 'card'); await put(join(source, 'DCIM', 'dsc00005.jpg'), 'replaced');
      const metadata = async () => ({ fields: {}, camera: 'ILCE-7M4', date: '2026-10-25T10:00:00' });
      const { plans: [transfer] } = await plan(source, [library], { backup: false, template: '{year}/{yyyymm}/{camera}', layout: 'flat', unknownRules: {} }, metadata);
      const book = new ConflictBook(), byId = new Map(transfer!.entries.map(entry => [entry.id, entry]));
      assert.deepEqual((await execute(transfer!, undefined, undefined, { onFileOutcome: outcome => { book.note(outcome, byId.get(outcome.entryId), transfer!, 0); } })).errors, []);
      // The same photo is one conflict, at the library's own name; the other photo was copied under a conflict name, unasked.
      // The library file is shown (and later set aside) under the name its folder lists, as the app does.
      for (const item of book.list()) book.retarget(item.id, await nameOnDisk(item.existing));
      const conflicts = book.list().sort((a, b) => a.relative.localeCompare(b.relative));
      assert.equal(conflicts.length, 2);
      assert.deepEqual(conflicts.map(item => item.existing), [join(folder, 'DSC00003.JPG'), join(folder, 'DSC00005.JPG')], `this system's case rule: ${profile.namesIgnoreCase ? 'ignores case' : 'case-sensitive'}`);
      assert.equal(conflicts[0]!.relative, 'DCIM/dsc00003.jpg');
      book.choose('keep', [conflicts[0]!.id]); book.choose('overwrite', [conflicts[1]!.id]);
      const results = await applyConflictChoices(book.take());
      assert.ok(results.every(item => item.ok), String(results.map(item => item.error)));
      // Overwrite keeps the library's own name (the card's case is not taken over), and Undo gives the original back under it.
      const names = async () => (await readdir(folder)).filter(name => /dsc00005/i.test(name));
      assert.deepEqual(await names(), ['DSC00005.JPG']);
      await undoOrganization(library, results.find(item => item.journal)!.journal!);
      assert.deepEqual(await names(), ['DSC00005.JPG']);
      assert.equal(await readFile(join(folder, 'DSC00005.JPG'), 'utf8'), 'replaced');
      const written = (await readdir(library, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() && !entry.parentPath.includes('Photo Importer Data')).map(entry => posixRelative(library, join(entry.parentPath, entry.name)));
      assert.ok([...Map.groupBy(written, file => pathKey(file)).values()].every(group => group.length === 1), `no two names differ by case alone: ${written.join(', ')}`);
      assert.equal(written.filter(file => /dsc00003\.jpg$/i.test(file)).length, 2, 'the kept copy is under the conflict naming');
      assert.equal(await readFile(join(folder, 'dsc00004.jpg'), 'utf8'), 'library', 'the library file of another case is untouched');
      assert.ok(written.every(file => !file.includes('\\')));
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'USB camera without a drive letter reads as a short path': async profile => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { platform: profile.navigatorPlatform }, configurable: true });
    try {
      const { sourcePlace } = await import('../renderer/RootApp');
      assert.equal(sourcePlace({ name: 'Z f', path: 'camera://%3A%3A%7B20D04FE0%7D', transport: 'camera' }), profile.cameraPlace);
      assert.equal(sourcePlace({ name: 'Card', path: profile.volumes()[0]!.path, transport: 'storage' }), profile.volumes()[0]!.path);
    } finally { if (saved) Object.defineProperty(globalThis, 'navigator', saved); }
  },
  'Mac system files: skipped on sources, and .DS_Store removed only as a plain file the system names .DS_Store': async (profile, t) => {
    if (!onNative(profile, t)) return;
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-mac-files-')));
    try {
      const finder = Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from('Bud1'), Buffer.alloc(56)]);
      const has = (file: string) => lstat(file).then(() => true, () => false);
      // Source: on, a card's Finder files are not listed; off, they are (as system files).
      const card = join(root, 'card', 'DCIM'); await mkdir(card, { recursive: true });
      await writeFile(join(card, 'A.JPG'), 'jpeg'); await writeFile(join(card, '.DS_Store'), finder); await writeFile(join(card, '._A.JPG'), 'apple double');
      assert.equal((await inventory(join(root, 'card'))).files.length, 1);
      assert.equal((await inventory(join(root, 'card'), { keepMacFiles: true })).files.filter(file => file.system?.id === 'macos-system').length, 2);
      // Destination: a lower-case name is the same file where names ignore case.
      const library = join(root, 'library'), cleaner = appleDoubleCleaner(), placed = () => true;
      const lower = join(library, 'lower'); await mkdir(lower, { recursive: true });
      await writeFile(join(lower, 'A.JPG'), 'jpeg'); await writeFile(join(lower, '.ds_store'), finder);
      await cleaner.besideFile(join(lower, 'A.JPG'), library, placed);
      assert.equal(await has(join(lower, '.ds_store')), !profile.namesIgnoreCase, 'case rule');
      const exact = join(library, 'exact'); await mkdir(exact);
      await writeFile(join(exact, 'A.JPG'), 'jpeg'); await writeFile(join(exact, '.DS_Store'), finder);
      await cleaner.besideFile(join(exact, 'A.JPG'), library, placed);
      assert.equal(await has(join(exact, '.DS_Store')), false);
      // This system's folder link named .DS_Store is never removed or entered.
      const linked = join(library, 'linked'), target = join(root, 'target'); await mkdir(linked); await mkdir(target);
      await writeFile(join(target, 'keep.txt'), 'keep'); await writeFile(join(linked, 'A.JPG'), 'jpeg');
      await profile.link(target, join(linked, '.DS_Store'));
      await cleaner.besideFile(join(linked, 'A.JPG'), library, placed);
      assert.ok((await lstat(join(linked, '.DS_Store'))).isSymbolicLink(), 'the link stays');
      assert.deepEqual(await readdir(target), ['keep.txt']);
      // The app's own folders keep theirs.
      const records = join(library, 'Photo Importer Data'); await mkdir(records);
      await writeFile(join(records, 'A.JPG'), 'jpeg'); await writeFile(join(records, '.DS_Store'), finder);
      await cleaner.besideFile(join(records, 'A.JPG'), library, placed);
      assert.ok(await has(join(records, '.DS_Store')));
      assert.equal(cleaner.report.dsStore, profile.namesIgnoreCase ? 2 : 1);
      assert.ok(await has(join(card, '.DS_Store')), 'the source is never touched');
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'Mac system files: organizing a library a Mac wrote removes its bookkeeping "._" files in the folders touched, on any system': async (profile, t) => {
    if (!onNative(profile, t)) return;
    configureOrganizationRecovery('fixture-only-host-recovery-secret-32bytes');
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-mac-sidecars-')));
    try {
      const has = (file: string) => lstat(file).then(() => true, () => false);
      // Bookkeeping only (what macOS writes for every entry on exFAT), and one holding a Finder colour label.
      const header = () => { const b = Buffer.alloc(4096); b.writeUInt32BE(0x00051607, 0); b.writeUInt32BE(0x00020000, 4); return b; };
      const labelled = () => { const b = header(); b.writeUInt16BE(1, 24); b.writeUInt32BE(9, 26); b.writeUInt32BE(50, 30); b.writeUInt32BE(32, 34); b[50 + 9] = 0x0c; return b; };
      const library = join(root, 'photobackup'), incoming = join(library, 'incoming'), other = join(library, 'other'), linked = join(library, 'linked');
      await mkdir(incoming, { recursive: true }); await mkdir(join(library, '2019'), { recursive: true }); await mkdir(other);
      await writeFile(join(incoming, 'M.JPG'), Buffer.alloc(5000, 3)); await writeFile(join(incoming, 'notes.txt'), 'keep');
      await writeFile(join(other, 'notes.txt'), 'o');
      // This system's folder link: its "._" is not a folder's, so it stays.
      await profile.link(other, linked);
      const mac = { root: join(root, '._photobackup'), folder: join(library, '._incoming'), year: join(library, '._2019'), photo: join(incoming, '._M.JPG'), tagged: join(incoming, '._TAGGED.JPG'), link: join(library, '._linked') };
      for (const [name, file] of Object.entries(mac)) await writeFile(file, name === 'tagged' ? labelled() : header());
      const metadata = async () => ({ fields: {}, camera: 'Nikon Z f', date: '2024-02-03T12:00:00Z' });
      const review = (await plan(library, [library], { backup: false, reorganize: true, template: '{year}/{yyyymm}/{camera}', layout: 'flat' }, metadata)).plans[0]!;
      const result = await executeReorganization(review, undefined, undefined, { removeAppleDouble: true });
      assert.deepEqual(result.errors, []);
      for (const name of ['root', 'folder', 'year', 'photo'] as const) assert.equal(await has(mac[name]), false, name);
      assert.ok(await has(mac.tagged), 'a "._" holding a label stays');
      assert.ok(await has(mac.link), 'the "._" of a folder link is not a folder\'s');
      assert.ok(result.appleDouble!.kept >= 1 && result.appleDouble!.removed + result.appleDouble!.orphans >= 4);
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'time left: publishing is priced as this system publishes on each file system': async (profile, t) => {
    const tracker = new EtaTracker(), [card, ssd] = profile.volumes(), drive = (fsType?: string, external = false) => ({ id: fsType, transport: 'storage', fsType, external });
    // The adapter's own names: an exFAT card or SSD (no hard links) publishes by copying, or is written directly where the system does that.
    for (const volume of [card!, ssd!]) {
      assert.equal(tracker.predictPublish([drive(volume.fsType, true)]), 'copy', `${volume.name}: ${volume.fsType}`);
      assert.equal(tracker.predictDirect([drive(volume.fsType, true)], profile.platform), profile.exfatDirect ? 1 : 0, `${volume.name} written directly`);
    }
    // The system's own disk links, and a job between two of its internal disks starts from disk rates, not a card's.
    assert.equal(tracker.predictPublish([drive(profile.systemDisk)]), 'link', profile.systemDisk);
    assert.equal(tracker.predictDirect([drive(profile.systemDisk)], profile.platform), 0);
    assert.ok(localDrives({ source: drive(profile.systemDisk), destinations: [drive(profile.systemDisk)] }));
    assert.ok(!localDrives({ source: drive(card!.fsType, true), destinations: [drive(profile.systemDisk)] }), 'a card is not an internal disk');
    if (!onNative(profile, t)) return;
    const root = await mkdtemp(join(tmpdir(), 'feature-publish-'));
    try {
      // What 'link' assumes: a staged copy is published as a hard link on this system's own disk.
      const staged = join(root, 'A.JPG.partial'), published = join(root, 'A.JPG'); await writeFile(staged, 'jpeg');
      await link(staged, published);
      assert.equal((await stat(published)).nlink, 2);
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'drive formats: each format the system reports is recognized, with what it reads and writes, and FAT32 refuses files over 4 GB before copying': async (profile, t) => {
    // docs/drive-formats.md: the adapter's own names for each format, and this system's native access to it.
    const volumes = profile.formats.volumes();
    assert.deepEqual(volumes.map(volume => ({ format: driveFormat(volume.fsType), access: nativeAccess(driveFormat(volume.fsType), profile.platform), ...(volume.readOnly ? { readOnly: true } : {}) })), profile.formats.expect);
    // exFAT is read and written everywhere: the format for a drive that moves between systems.
    assert.equal(nativeAccess(driveFormat(profile.volumes()[1]!.fsType), profile.platform), 'readwrite');
    // FAT32 holds files up to 4 GiB - 1 byte: a larger one stops the import at planning, naming the file; other formats take it.
    const fat = volumes.find(volume => driveFormat(volume.fsType) === 'fat')!, others = volumes.filter(volume => driveFormat(volume.fsType) !== 'fat');
    const entry = (name: string, size: number, skip = false) => ({ id: name, source: join(tmpdir(), 'card', name), destination: join(fat.path, name), size, kind: 'Videos' as const, skip, family: name });
    const plans = [{ root: join(fat.path, 'photobackup'), entries: [entry('C0001.MP4', FAT32_MAX_FILE_BYTES), entry('C0002.MP4', FAT32_MAX_FILE_BYTES + 1), entry('C0003.MP4', 6e9, true)] }];
    assert.throws(() => checkFileSizes(plans, () => fat.fsType), (error: any) => error.key === 'error.fileTooLargeForFormat' && error.params.count === 1 && error.params.name === 'C0002.MP4' && error.params.format === 'FAT32');
    for (const volume of others) checkFileSizes(plans, () => volume.fsType);
    if (!onNative(profile, t)) return;
    // Every destination proves it can write, flush, read back, rename and delete; nothing of the probe is left.
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-probe-')));
    try {
      await probeDestination(root);
      assert.deepEqual(await readdir(root), []);
      // A write-denied folder (an ACL entry on Windows, mode bits elsewhere) is refused as read-only. Root ignores mode bits.
      if (process.platform !== 'win32' && !unixPermissions) return t.diagnostic('root ignores permission bits');
      const locked = join(root, 'locked'); await mkdir(locked); await denyWrite(locked);
      try { await assert.rejects(probeDestination(locked), (error: any) => error.key === 'error.destinationReadOnly'); }
      finally { await allowWrite(locked); }
      assert.deepEqual(await readdir(locked), []);
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'USB camera: planned from its file list and imported straight into the library, nothing downloaded to a temporary folder': async (profile, t) => {
    if (!onNative(profile, t)) return;
    configureOrganizationRecovery('fixture-only-host-recovery-secret-32bytes');
    assert.equal(LISTED_PARENT, profile.cameraFolder);
    // A temporary folder of its own: test files running alongside add theirs to the system one.
    await ownTemporaryFolder(t);
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-camera-')));
    const temporary = new Set(await readdir(tmpdir()));
    try {
      const library = join(root, 'photobackup'), day = Date.parse('2026-10-25T10:00:00Z');
      const contents: Record<string, Buffer> = { 'Slot 1/DCIM/100NZ_F/DSC_0001.NEF': Buffer.alloc(300_000, 1), 'Slot 1/DCIM/100NZ_F/DSC_0002.NEF': Buffer.alloc(200_000, 2), 'Slot 2/DCIM/100NZ_F/DSC_0003.JPG': Buffer.alloc(100_000, 3) };
      await mkdir(join(library, '2026', '202610', 'NIKON Z f'), { recursive: true });
      await writeFile(join(library, '2026', '202610', 'NIKON Z f', 'DSC_0001.NEF'), contents['Slot 1/DCIM/100NZ_F/DSC_0001.NEF']!);
      const read = new Map<string, number>();
      const camera = registerListedSource({ id: `feature-${profile.platform}`, files: Object.entries(contents).map(([relative, data]) => ({ relative, size: data.length, modifiedMs: day })),
        read: async (file, offset, length) => { read.set(file.relative, (read.get(file.relative) ?? 0) + Math.min(length, contents[file.relative]!.length - offset)); return contents[file.relative]!.subarray(offset, offset + length); } });
      t.after(camera.unregister);
      assert.ok(camera.root.startsWith(profile.cameraFolder + sep));
      const looked: string[] = [];
      const metadata = async (file: string) => { looked.push(posixRelative(camera.root, file)); return { fields: {}, camera: 'NIKON Z f', date: '2026-10-25T10:00:00' }; };
      const { plans } = await plan(camera.root, [library], { backup: false, template: '{year}/{yyyymm}/{camera}', layout: 'flat', unknownRules: {}, duplicates: true }, metadata);
      const entries = plans[0]!.entries, name = (entry: { source: string }) => posixRelative(camera.root, entry.source);
      // The one already in the library is confirmed by content and never looked at again; only the new ones are routed.
      assert.deepEqual(looked.sort(), ['Slot 1/DCIM/100NZ_F/DSC_0002.NEF', 'Slot 2/DCIM/100NZ_F/DSC_0003.JPG']);
      assert.deepEqual(entries.filter(entry => entry.skip).map(name), ['Slot 1/DCIM/100NZ_F/DSC_0001.NEF']);
      assert.equal(read.get('Slot 1/DCIM/100NZ_F/DSC_0001.NEF'), 300_000, 'the possible duplicate is read once, to compare');
      assert.equal(read.get('Slot 1/DCIM/100NZ_F/DSC_0002.NEF'), undefined, 'a new file is not read to plan it');
      const result = await execute(plans[0]!);
      assert.deepEqual(result.errors, []);
      assert.equal(result.copied, 2);
      for (const file of ['DSC_0002.NEF', 'DSC_0003.JPG']) {
        const copy = await readFile(join(library, '2026', '202610', 'NIKON Z f', file)), original = Object.entries(contents).find(([relative]) => relative.endsWith(file))![1];
        assert.equal(createHash('sha256').update(copy).digest('hex'), createHash('sha256').update(original).digest('hex'));
      }
      assert.deepEqual((await readdir(tmpdir())).filter(entry => !temporary.has(entry) && !entry.startsWith('feature-camera-')), [], 'nothing was written to the temporary folder');
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'publishing: a drive without hard links (exFAT) gets copies instead of failing': profile => {
    // Real case: Windows reports a hard link on exFAT as EISDIR, and every new file of an import failed.
    assert.equal(linkRefused(Object.assign(new Error('link'), { code: profile.noHardLinkError }), profile.platform), true, profile.noHardLinkError);
    assert.equal(linkRefused(Object.assign(new Error('link'), { code: 'ENOENT' }), profile.platform), false, 'a missing file is a real error');
    assert.equal(linkRefused(Object.assign(new Error('link'), { code: 'EEXIST' }), profile.platform), false, 'an existing name is a real error');
  },
  'Clean up for a stopped job: the copies it left in the destination go, nothing else; a USB camera import leaves nothing in the temporary folder': async (profile, t) => {
    if (!onNative(profile, t)) return;
    configureOrganizationRecovery('fixture-only-host-recovery-secret-32bytes');
    // A temporary folder of its own: test files running alongside add theirs to the system one.
    await ownTemporaryFolder(t);
    const base = await realpath(await mkdtemp(join(tmpdir(), 'feature-job-cleanup-')));
    const before = new Set(await readdir(tmpdir()));
    // A camera import reads the camera where it is (platform/source-fs): its only leftovers are partial copies in the destination.
    const original = Buffer.alloc(4000, 1);
    const camera = registerListedSource({ id: `feature-cleanup-${profile.platform}`, files: [{ relative: 'Slot 1/DCIM/100NZ_F/DSC_0001.NEF', size: original.length, modifiedMs: Date.parse('2024-02-03T12:00:00Z') }], read: async (_file, offset, length) => original.subarray(offset, offset + length) });
    try {
      const root = join(base, 'backup'), other = join(base, 'other.partial');
      await mkdir(root); await writeFile(other, 'x');
      const [transfer] = (await plan(camera.root, [root], { backup: false, template: '{year}/{camera}', layout: 'flat', unknownRules: {} }, async () => ({ camera: 'Nikon Z f', date: '2024-02-03T12:00:00Z', fields: {} }))).plans;
      const staging = await storeFolder(await storeFor(root), IMPORTS, STAGING);
      await withJob('feature-job', async () => {
        const staged = join(staging, `${randomUUID()}.partial`); await writeFile(staged, Buffer.alloc(1000, 1));
        await recordPartial('stage', staged, await lstat(staged, { bigint: true }), transfer!.entries[0]!, transfer!, new Map());
      });
      const found = await findRunResidue({ job: 'feature-job', ...runTrace('feature-job')! });
      assert.deepEqual(found.items.map(item => item.kind), ['resumable'], 'the partial copy, and no temporary folder');
      await cleanResidue(found);
      assert.deepEqual(await readdir(staging), []);
      assert.equal(await readFile(other, 'utf8'), 'x', 'another file stays');
      assert.deepEqual((await readdir(tmpdir())).filter(name => !before.has(name) && /photo-importer/i.test(name)), []);
    } finally { camera.unregister(); await rm(base, { recursive: true, force: true }); }
  },
  'rescans: a photo a camera adds to a folder whose timestamp it restores is still found': async (profile, t) => {
    const { FOLDER_KEY_PROVES_NAMES } = await import('../core/inventory');
    if (!onNative(profile, t)) return;
    assert.equal(FOLDER_KEY_PROVES_NAMES, profile.folderKeyProvesNames);
    const source = await realpath(await mkdtemp(join(tmpdir(), 'feature-rescan-')));
    try {
      const folder = join(source, 'DCIM', '100TEST'), stamp = new Date('2026-01-01T00:00:00Z');
      await mkdir(folder, { recursive: true });
      for (const name of ['DSC0.JPG', 'DSC1.JPG']) await writeFile(join(folder, name), 'photo');
      await utimes(folder, stamp, stamp);
      const first = await inventory(source, {});
      // Twenty times, since a missed name depended on timing on Windows.
      let listing = first.listing;
      for (let round = 0; round < 20; round++) {
        await writeFile(join(folder, `NEW${round}.JPG`), 'shot later'); await utimes(folder, stamp, stamp);
        const again = await inventory(source, { reuse: listing });
        assert.ok(again.files.some(file => file.relative.endsWith(`NEW${round}.JPG`)), `round ${round}: the new photo is found`);
        listing = again.listing;
      }
    } finally { await rm(source, { recursive: true, force: true }); }
  },
  'Library browser drag to Lightroom: files go out as native paths of this system, each RAW with its .xmp sidecar': async (profile, t) => {
    if (!onNative(profile, t)) return;
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'drag-out-'))), root = join(dir, 'Photos'), month = join(root, '2026', '202609');
    const catalog = openCatalog(':memory:');
    try {
      await mkdir(month, { recursive: true });
      for (const name of ['DSC_0001.NEF', 'DSC_0001.xmp', 'DSC_0002.NEF', 'DSC_0003.JPG']) await writeFile(join(month, name), name);
      const binding = await bindLibrary({ root, mountPath: dir, volumeId: 'disk', name: 'Photos', role: 'photos', rulesScope: 'r', online: true });
      const coordinator = new CatalogCoordinator(catalog, { metadata: async () => ({ fields: {} }), options: () => ({ template: '{year}/{camera}', layout: 'flat' }) });
      await coordinator.configure([binding]); await coordinator.refresh(binding.library.libraryId, new AbortController().signal);
      const libraryId = binding.library.libraryId;
      const query = { libraryId, filters: [], sort: { field: 'name' as const, direction: 'asc' as const }, limit: 200 };
      const rows = (await catalog.query(query)).rows;
      assert.deepEqual(rows.map(row => row.relativePath), ['2026/202609/DSC_0001.NEF', '2026/202609/DSC_0002.NEF', '2026/202609/DSC_0003.JPG'], 'the catalog keeps / paths; the sidecar is a companion, not a row');
      const source = { query: (q: typeof query) => catalog.query(q), companions: (id: string, ids: string[]) => catalog.companions(id, ids), resolve: (fileId: string) => resolveCatalogFile(catalog, binding, fileId, async () => true) };
      const expected = (...names: string[]) => names.map(name => join(month, name));
      const all = await collectDragFiles({ libraryId, query, except: [] }, source);
      assert.deepEqual(all.files, expected('DSC_0001.NEF', 'DSC_0001.xmp', 'DSC_0002.NEF', 'DSC_0003.JPG'), 'every photo shown, each RAW followed by its sidecar');
      for (const file of all.files) { assert.match(file, profile.dropPath, `${file} reads as a ${profile.platform} path`); assert.ok((await stat(file)).isFile()); }
      const chosen = await collectDragFiles({ libraryId, fileIds: [rows[0]!.fileId] }, source);
      assert.deepEqual(chosen.files, expected('DSC_0001.NEF', 'DSC_0001.xmp'), 'only the chosen photo, with its sidecar');
      const except = await collectDragFiles({ libraryId, query, except: [rows[0]!.fileId] }, source);
      assert.deepEqual(except.files, expected('DSC_0002.NEF', 'DSC_0003.JPG'));
      await rm(join(month, 'DSC_0002.NEF'));
      const gone = await collectDragFiles({ libraryId, query, except: [] }, source);
      assert.equal(gone.skipped, 1, 'a file removed since indexing is left out'); assert.equal(gone.files.length, 3);
    } finally { await catalog.close(); await rm(dir, { recursive: true, force: true }); }
  },
  'USB camera: each card slot and the total capacity are shown': () => {
    assert.deepEqual(cameraCapacity([{ name: 'Slot 1', total: 128, free: 64 }, { name: 'Slot 2', total: 128, free: 32 }]),
      { storages: [{ name: 'Slot 1', total: 128, free: 64 }, { name: 'Slot 2', total: 128, free: 32 }], total: 256, free: 96 });
  },
  'USB camera with two card slots: each slot is a source of its own, read as USB, the camera, then the slot': async profile => {
    const camera = { cameraID: 'camera-1', name: 'Z f', storages: [{ id: '10001', name: 'Slot 1', total: 128, free: 64 }, { id: '20001', name: 'Slot 2', total: 128, free: 32 }] };
    const sources = cameraSourcesFrom([camera]);
    assert.deepEqual(sources.map(source => [source.id, source.name, source.total, source.free]),
      [['camera:camera-1|10001', 'Z f · Slot 1', 128, 64], ['camera:camera-1|20001', 'Z f · Slot 2', 128, 32]]);
    assert.deepEqual(sources.map(source => cameraOf(source).storageID), ['10001', '20001']);
    const [single] = cameraSourcesFrom([{ ...camera, storages: camera.storages.slice(0, 1) }]);
    assert.deepEqual([single!.id, single!.name, cameraOf(single!).storageID], ['camera:camera-1', 'Z f', undefined]);
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { platform: profile.navigatorPlatform }, configurable: true });
    try {
      const { sourcePlace } = await import('../renderer/RootApp');
      // This system's separator, as it reads in the camera's own place ("USB/Z f" or "USB\Z f").
      const separator = profile.cameraPlace.slice('USB'.length, -'Z f'.length);
      assert.equal(sourcePlace(sources[0]!), `${profile.cameraPlace}${separator}Slot 1`);
      assert.equal(sourcePlace(single!), profile.cameraPlace);
    } finally { if (saved) Object.defineProperty(globalThis, 'navigator', saved); }
  },
  'other files: what is not a camera photo or video goes to the folder beside the library, moved there by an undoable organization': async (profile, t) => {
    // This system's paths: beside the library on the same drive, or inside a library that is the top of its drive.
    const paths = profile.platform === 'win32' ? win32 : posix;
    assert.equal(otherFilesPlace(profile.otherFiles.library, true, paths), profile.otherFiles.beside);
    assert.equal(otherFilesPlace(profile.otherFiles.top, false, paths), profile.otherFiles.inside);
    if (!onNative(profile, t)) return;
    configureOrganizationRecovery('fixture-only-host-recovery-secret-32bytes');
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-other-')));
    try {
      const library = join(root, 'photobackup'), other = join(root, 'photobackup-otherfiles'), when = new Date(2026, 0, 15, 12);
      const put = async (file: string, text: string) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text); await utimes(file, when, when); };
      await put(join(library, '2026', '202601', 'NIKON Z f', 'DSC_0001.NEF'), 'raw');
      await put(join(library, '2026', '202601', 'Screenshots', 'Screenshot_20260115-093000.png'), 'shot');
      await put(join(library, '2022', '202203', 'Unknown files', '_R6_1149.png'), 'unknown');
      await put(join(library, 'Problem files', 'Empty files', 'photobackup', 'Drive backups', 'photobackup', 'DCIM 2', 'EMPTY.JPG'), '');
      await put(join(library, 'archive.zip'), 'zip');
      assert.equal(await otherFilesRoot(library), other);
      const metadata = async (file: string) => file.endsWith('.NEF') ? { fields: {}, camera: 'NIKON Z f', date: '2026-01-15T10:00:00' } : { fields: {} };
      const found = await plan(library, [library], { backup: false, reorganize: true, collectProblems: true, template: '{year}/{yyyymm}/{camera}', layout: 'flat', noMetadata: 'folder' }, metadata);
      for (const part of destinationParts(found.plans[0]!)) assert.deepEqual((await executeReorganization(part)).errors, []);
      const listed = async (folder: string) => (await readdir(folder, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() && !/Photo Importer/.test(entry.parentPath)).map(entry => posixRelative(folder, join(entry.parentPath, entry.name))).sort();
      assert.deepEqual(await listed(library), ['2026/202601/NIKON Z f/DSC_0001.NEF']);
      // Stored with "/" whatever the system; no old folder rebuilt, nothing nested again.
      assert.deepEqual(await listed(other), ['Broken files/Empty files/EMPTY.JPG', 'Other files/2026/202601/archive.zip', 'Screenshots/2026/202601/Screenshot_20260115-093000.png', 'Unknown files/2022/202203/_R6_1149.png']);
      const { getOrganizationRecovery } = await import('../core/recovery');
      for (const folder of [other, library]) for (const job of await getOrganizationRecovery(folder)) await undoOrganization(folder, job.id);
      assert.deepEqual(await listed(library), ['2022/202203/Unknown files/_R6_1149.png', '2026/202601/NIKON Z f/DSC_0001.NEF', '2026/202601/Screenshots/Screenshot_20260115-093000.png', 'Problem files/Empty files/photobackup/Drive backups/photobackup/DCIM 2/EMPTY.JPG', 'archive.zip']);
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'releasing files: once an import, a stop, Clean up or an organization ends, nothing it used is held open, so other programs can change the files and the drive ejects': async (profile, t) => {
    if (!onNative(profile, t)) return;
    configureOrganizationRecovery('fixture-only-host-recovery-secret-32bytes');
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-release-')));
    try {
      const card = join(root, 'card'), library = join(root, 'photobackup'), when = new Date(2026, 9, 25, 12), first = join(card, 'DCIM', '100MSDCF', 'DSC00000.JPG');
      for (let index = 0; index < 6; index++) { const file = join(card, 'DCIM', '100MSDCF', `DSC0000${index}.JPG`); await mkdir(dirname(file), { recursive: true }); await writeFile(file, Buffer.alloc(1_500_000 + index, index + 1)); await utimes(file, when, when); }
      await mkdir(library);
      // The probe finds a file this process holds.
      const held = await open(first, 'r');
      try { assert.deepEqual(await profile.heldOpen(root), [first], 'the probe finds an open file'); } finally { await held.close(); }
      const metadata = async () => ({ fields: {}, camera: 'ILCE-7M4', date: '2026-10-25T10:00:00' }), options = { backup: false as const, template: '{year}/{yyyymm}/{camera}', layout: 'flat' as const, unknownRules: {} };
      const stop = new AbortController();
      await withJob('feature-release', async () => {
        const { plans: [transfer] } = await plan(card, [library], options, metadata);
        await assert.rejects(execute(transfer!, stop.signal, progress => { if (progress.bytes > 0) stop.abort(); }), (error: Error) => error.name === 'AbortError');
      });
      assert.deepEqual(await profile.heldOpen(root), [], 'after Stop');
      await cleanResidue(await findRunResidue({ job: 'feature-release', ...runTrace('feature-release')! }));
      assert.deepEqual(await profile.heldOpen(root), [], 'after Clean up');
      const { plans: [transfer] } = await plan(card, [library], options, metadata);
      assert.deepEqual((await execute(transfer!)).errors, []);
      assert.deepEqual(await profile.heldOpen(root), [], 'after an import');
      await writeFile(join(library, 'stray.JPG'), Buffer.alloc(1000, 9));
      const { plans: [organization] } = await plan(library, [library], { ...options, reorganize: true }, metadata);
      assert.deepEqual((await executeReorganization(organization!)).errors, []);
      assert.deepEqual(await profile.heldOpen(root), [], 'after an organization');
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'previews: the system\'s decoder makes the picture, or the app\'s own one where the system has none': async (profile, t) => {
    if (!onNative(profile, t)) return;
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-previews-')));
    try {
      // A 1×1 PNG every decoder reads, and a stand-in for the app's Electron decoder that records what it is asked.
      const photo = join(root, 'photo.png'), clip = join(root, 'clip.mp4'), output = join(root, 'out.jpg'), asked: string[] = [];
      await writeFile(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6XHgAAAAASUVORK5CYII=', 'base64')); await writeFile(clip, 'not a video');
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
      const decoders = systemDecoders(async () => undefined, { shell: async file => { asked.push('shell ' + file); return jpeg; }, image: async file => { asked.push('image ' + file); return jpeg; } });
      assert.equal(await decoders.decode(photo, output, 64), true, 'a photo gets a picture');
      assert.ok((await stat(output)).size > 0);
      assert.deepEqual(asked, profile.previews.photos === 'system' ? [] : [`${profile.previews.photos} ${photo}`], 'the decoder this system uses');
      asked.length = 0;
      // Quick Look's poster of a real video is the Mac's own; elsewhere the poster comes from the app's decoder or not at all.
      if (profile.previews.photos === 'system') return;
      assert.equal(await decoders.poster(clip, output, 64), profile.previews.posters, 'a video gets a poster frame where the system makes them');
      assert.deepEqual(asked, profile.previews.posters ? [`shell ${clip}`] : []);
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'previews: the larger Library browser preview reaches this system\'s decoder at its size, cached apart from the normal one': async (profile, t) => {
    if (!onNative(profile, t)) return;
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-large-previews-')));
    try {
      const photo = join(root, 'photo.png'), cache = join(root, 'cache'), sizes: number[] = [];
      await writeFile(photo, png(64, 48));
      // macOS decodes with its own sips here. On Windows and Linux the app's Electron decoder cannot run in a test: a stand-in
      // records the size it is asked for (the decoding itself is measured in the next feature where it can run).
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]), record = async (_file: string, size: number) => { sizes.push(size); return jpeg; };
      const decoders = systemDecoders(async () => undefined, { shell: record, image: record });
      // What the renderer may send over IPC, coerced as the handler does: the normal size, the large one, or anything else (the normal one).
      for (const asked of [undefined, PREVIEW_SIZES.large, 99999, '1600', PREVIEW_SIZES.normal]) assert.equal((await previewThumbnail(photo, asked, { cache, decoders })).via, 'system', String(asked));
      assert.equal((await readdir(cache)).filter(name => name.endsWith('.jpg')).length, 2, 'each size is cached on its own');
      assert.deepEqual(sizes, profile.previews.photos === 'system' ? [] : [PREVIEW_SIZES.normal, PREVIEW_SIZES.large], 'the app\'s decoder is asked for each size once');
    } finally { await rm(root, { recursive: true, force: true }); }
  },
  'previews: each size, measured from this system\'s real decoder, is no larger than asked, the large one larger, and a small picture never enlarged': async (profile, t) => {
    if (!onNative(profile, t)) return;
    const measured = profile.previews.measured;
    if ('skip' in measured) { t.skip(`needs the app's decoder: ${measured.skip}`); return; }
    const root = await realpath(await mkdtemp(join(tmpdir(), 'feature-measured-previews-')));
    try {
      const wide = join(root, 'wide.png'), small = join(root, 'small.png'), cache = join(root, 'cache');
      await writeFile(wide, png(2400, 1600)); await writeFile(small, png(600, 400));
      const decoders = systemDecoders(async () => undefined, measured.native), options = { cache, decoders };
      const normal = longerSide(await previewThumbnail(wide, undefined, options)), large = longerSide(await previewThumbnail(wide, PREVIEW_SIZES.large, options));
      assert.ok(normal <= PREVIEW_SIZES.normal, `the normal picture's longer side ${normal} fits ${PREVIEW_SIZES.normal}`);
      assert.ok(large <= PREVIEW_SIZES.large, `the large picture's longer side ${large} fits ${PREVIEW_SIZES.large}`);
      assert.ok(large > normal, `the large picture (${large}) is larger than the normal one (${normal})`);
      for (const asked of [undefined, PREVIEW_SIZES.large]) {
        const side = longerSide(await previewThumbnail(small, asked, options));
        assert.ok(side <= 600, `a 600 px picture asked at ${asked ?? 'the normal size'} keeps at most its own size (got ${side})`);
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  },
};

/** Registers every feature for one platform. */
export function testFeatures(profile: PlatformProfile) {
  for (const [name, check] of Object.entries(FEATURES)) test(`${profile.platform}: ${name}`, t => check(profile, t));
}
