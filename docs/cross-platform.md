# Cross-platform policy

Automatic Photo Importer is one codebase for **macOS, Windows and Linux**. Every change (a feature, a fix, a setting, a string, a release) goes to all of them. A change that works on one system and is unknown on the others is not finished.

## Platforms and architectures

[`release-targets.json`](../release-targets.json) is the one list of what ships. The build scripts read it, and `desktop/tests/platform-parity.test.ts` fails if a build disagrees with it.

| Platform | Released now | Planned |
| --- | --- | --- |
| macOS | arm64 (Apple silicon) only | — (Intel Macs are not supported) |
| Windows | x64 | arm64 |
| Linux | — | x64, arm64 |

To release a planned target, move it from `planned` to `release`, make the packaging build it, and run the hardware checks below on that machine.

This document is the contract. [Shared desktop implementation](multiplatform-migration.md) describes the architecture; this page says how to keep the versions together.

## The rules

1. **One shared implementation.** Product behavior lives in `desktop/core`, `desktop/renderer` and the shared parts of `desktop/main.ts`. Do not fork logic per OS. Only the code that talks to the operating system differs, and it lives in `desktop/platform/` behind one function that every OS implements.
2. **Each platform-specific branch names all three systems.** When code checks `process.platform`, it handles `darwin`, `win32` and `linux` explicitly, or says in a comment why one case covers the others. A Mac-only branch with no Windows/Linux answer is a bug.
3. **Ship to every platform at once.** A new capability that needs an OS adapter (cameras, ejecting, timestamps, durability) gets its adapter on every OS in the same change. If one OS truly cannot do it yet, the UI says so on that OS, and the gap goes in [Known gaps](#known-gaps) below with an owner.
4. **Same records everywhere.** Anything written to disk (records, journals, indexes, receipts) must mean the same thing on every OS. Store relative paths with `/` (use `posixRelative` in `desktop/core/paths.ts`), and never store a drive letter or `/Volumes/…` as identity.
5. **Every string in every language.** User-facing text goes through `i18n.tsx` with all four languages (`en`, `zh-Hans`, `zh-Hant`, `ja`), on every OS.
6. **Every platform tests the same features.** Behavior that touches the operating system is tested per platform, but always as the same app feature. See [Platform tests](#platform-tests).
7. **Shared tests pass on every OS.** Use `path.join`/`path.sep` or `posixRelative` instead of literal `/` in expected paths, and `pathToFileURL(file).href` (or `fileURLToPath`) for module paths. `desktop/tests/fixtures/os.ts` has the helpers: `slash`/`native` for in-memory relative paths, `linkFolder` (a junction on Windows without Developer Mode), `denyRead`/`denyWrite` (mode bits, or an `icacls` deny entry on Windows) and the skip reasons `needsFileSymlinks`/`needsUnixPermissions`. A test that needs a capability one OS lacks skips itself there with a reason; it never fails silently.

## Platform tests

Each platform has its own test file, and all of them check the same app features:

- `desktop/tests/platform-features.ts` is the one list of features (`FEATURES`), each with its assertions written once: drive detection, refusing a camera card reached through a folder link, durable writes, `/` in stored paths, a records folder made on another system (and the journals of a computer it does not list yet shown as notes, once per drive), library names valid on every system (`portableName`, no two names differing only by case in one folder), how a USB camera's location reads (and a card slot's), a camera's card slots and capacity, each slot of a camera with several as a source of its own (stable id, own capacity, listing and reading only that slot), a USB camera planned from its file list and imported straight into the library (nothing in the temporary folder), Clean up for a stopped job removing only the copies it left, never deleting on a camera (a card is camera media, and Delete originals and Remove confirmed duplicates refuse it, also through a folder link, while a duplicate on another disk is deleted), drive formats (each format the adapter reports, what this system reads and writes, FAT32's 4 GB limit refused before copying, and the destination probe), and Mac system files (skipping `.DS_Store`/`._` on sources, and removing `.DS_Store` only as a plain file by the system's case rules, never through a link or inside the app's folders), and an organization removing the bookkeeping-only `._` files a Mac left in the folders it touches, keeping one that holds a label or belongs to a folder link, and same-name conflicts (a photo already in the library under its name in another case is one conflict; Keep both never adds a name of another case, and Overwrite and its Undo keep the name the library has), releasing files (after an import, a stop, Clean up and an organization nothing under the drives is held open, found with this system's own probe: exclusive opens on Windows, `lsof` on macOS, `/proc/self/fd` on Linux; `release-handles.test.ts` checks the same for every operation with a tracker of every open through `fs`, on any system), and other files (the `-otherfiles` folder beside the library, or inside a library at the top of its drive, by each system's path rules; an organization moving screenshots, unknown, broken and non-media files there with `/` in what is stored, and undo bringing them back).
- `desktop/tests/platforms/darwin.ts`, `win32.ts` and `linux.ts` are the profiles. Each supplies that system's real data and setup: `diskutil` output, `/Volumes` and symbolic links on macOS; `Get-Volume` JSON, `D:\` and junctions on Windows; `lsblk` output, `/media` and symbolic links on Linux.
- `platform-darwin.test.ts`, `platform-win32.test.ts` and `platform-linux.test.ts` each run the whole list with their profile. Features that use recorded tool output run on any machine; features that need the real filesystem run on their own system and skip elsewhere, saying why.
- `platform-parity.test.ts` checks that all three files run the shared list, and that the builds match `release-targets.json`.

To add an OS-dependent feature: add it to `FEATURES`, give every profile what it needs (TypeScript refuses a profile that is missing a field), and run the tests on each released platform.

## Platform differences to design for

| Area | macOS | Windows | Linux |
| --- | --- | --- | --- |
| Drives | `diskutil`, `/Volumes/<name>` | PowerShell `Get-Volume`, `D:\`; no label → "Sony DSC (D:)" | `lsblk`, `/proc/self/mountinfo` |
| Which card is mounted where an import started (`mountedMedium` in `desktop/platform/volumes.ts`; checked before planning and again before copying) | Volume UUID, asked of `diskutil` again at each check | The volume's serial number (`st_dev`): a card reader's drive keeps one volume id whatever card is in it | Volume UUID from `lsblk` |
| Drive media (icon and name) | Partition and whole-disk `diskutil info`: bus, removable, the reader's or medium's name, optical type | `Get-Volume`/`Get-Disk`: DriveType CD-ROM, BusType, FriendlyName/Model | `lsblk`: TRAN, TYPE rom, `fd*`, MODEL/VENDOR | Shared rules in `desktop/core/storage-media.ts`: SD, microSD, CompactFlash, CFast, CFexpress Type A/B, XQD, other memory card, a camera as a USB drive, USB flash drive, external disk, CD/DVD, floppy. A card's type comes from its reader's name; a reader that does not name it shows a memory card. |
| USB camera without a drive (MTP/PTP) | ImageCaptureCore helper (`Sources/CameraBridge`) | Portable Devices bridge (`desktop/platform/windows-camera.ts`) | Not yet: see Known gaps |
| Camera details (battery, serial, brand, each card's contents, a camera not answering) | The helper: PTP device info and battery, the USB vendor id, contents from ImageCaptureCore's catalog, still-image USB devices (class 06) not offered for 35 s | The bridge: WPD device properties (power level, serial number; read once a minute), the vendor id and a serial from the PnP id, still-image USB devices (class 06 in `Win32_PnPEntity`) not offered as a portable device for 20 s; a camera with no storage is loading for 15 s, then has no card; contents from one background listing of the camera (`withListedContents`), reused by the shutter-count read | — |
| Camera shown as | `USB/<name>`; a camera with several card slots is one source per slot, `USB/<name>/<slot>` (slots are the catalog's top-level folders, read in a short session when the camera connects; no capacity) | `USB\<name>`; with several card slots, one source per slot, `USB\<name>\<slot>` with its capacity (slots are the MTP storages, id from `SID-{…}`) | — |
| Camera card slots | `list` reports `storages: [{id, name}]` when there are several; `files` with `storageID` lists only that slot (its reads then stay in it) | Same protocol; `storages` carry `total`/`free` too | — |
| Choices for a card slot | A slot's source id is `camera:<camera id>\|<storage id>`. Until the user decides for a slot, it follows the import/ignore choice and history saved for the whole camera (`camera:<camera id>`) before slots were sources (`device-selection.ts`); a camera with one storage keeps `camera:<camera id>` | Same | — |
| Drive activity (utilization and speed on each drive, `desktop/platform/drive-activity.ts`) | `ioreg` IOBlockStorageDriver statistics per whole disk (`disk6`) | Raw `Win32_PerfRawData_PerfDisk_PhysicalDisk` counters from one PowerShell kept running (about 20 ms a reading; CIM names are the same in every Windows language), by drive letter (`D:`), each letter reading its whole physical disk | `/proc/diskstats` per whole disk (`sdb`, `mmcblk0`), no process started |
| Created date on copies (`desktop/platform/file-timestamps.ts`) | The native helper on the open descriptor | `SetFileTime` on the copy's path through one PowerShell kept running (about 1 ms a file), checked through the open descriptor | Cannot be set (the kernel has no call for it); Modified only |
| Folder durability | `fsync` on the folder | Folders cannot be flushed; file contents are flushed before publishing (`DIRECTORY_SYNC_SUPPORTED`) | `fsync` on the folder |
| Publishing a verified copy (and its time left, `EtaTracker.predictPublish`/`predictDirect`) | Hard link on APFS; exFAT written directly, each file checked in place | Hard link on NTFS; exFAT staged, then published by copying | Hard link on ext4 and the like; exFAT staged, then published by copying |
| Flushing a file | Any handle | Needs a handle that may write (`syncFile` reopens with `O_RDWR`) | Any handle |
| Paths | `/`, case-insensitive by default (APFS) | `\`, case-insensitive, reserved names (`CON`, `NUL` …), no `<>:"/\|?*` | `/`, case-sensitive |
| Other files ([other-files.md](other-files.md)) | Beside the library: `/Volumes/A006/photobackup-otherfiles`; a mount point library (`/Volumes/A006`) keeps it inside, as its parent is the boot disk | `I:\photobackup-otherfiles`; a drive root library (`I:\`) keeps it inside as `I:\library-otherfiles` | `/media/<user>/A006/photobackup-otherfiles`; inside a mount point library, as on macOS |
| Names a library writes | Same rule everywhere: `portableName`/`portablePath` (`desktop/folder-template.ts`) replace what Windows refuses, drop trailing dots and spaces and prefix reserved names; allocation treats names that differ only by case as one, and on a case-sensitive volume (`caseVariant` in `desktop/core/index.ts`) a file already there under another case is that name | same | same |
| Symbolic links | Allowed | Need Developer Mode or admin | Allowed |
| Preview pictures (900 px; 1600 px for a large Library browser preview, `PREVIEW_SIZES` in `desktop/shared.ts`, each size cached apart in the app's own 2 GB cache). Same rule everywhere: a picture is scaled down to fit that size, never enlarged; a file the system cannot decode shows the camera's embedded preview, cached once for every size (`via: embedded`), and the browser does not ask it again at 1600 px | `sips -Z` (photos and RAW) at that size, or at the picture's own size when it is smaller (read first with `sips -g pixelWidth -g pixelHeight`); Quick Look `-s` (video posters) | The shell thumbnailer through Electron's `nativeImage` at that size (photos, RAW with installed codecs, video posters), scaled down by `fitWithin`; a codec that only has a smaller picture gives that one. The shell also keeps each picture in Explorer's own thumbnail cache (`%LOCALAPPDATA%\Microsoft\Windows\Explorer\thumbcache_*.db`, the 1600 px ones in `thumbcache_1920.db`), outside the app's cap; that cache is the system's, and Disk Cleanup (Thumbnails) empties it | Electron's decoder: JPEG and PNG only, scaled down by `fitWithin` |
| Window chrome (`frame`/`titleBarStyle` in `desktop/main.ts`, `.window-titlebar` and `.sidebar` in `desktop/renderer/RootApp.tsx` and `styles.css`) | The system's own window buttons (traffic lights, `titleBarStyle: hidden`) over the top of the sidebar, so the sidebar keeps a gap there (`native-mac-sidebar`) | Frameless: the app draws its own minimize, maximize and close buttons (`.window-controls`) at the right of the title bar; the sidebar starts at the top | Same as Windows |
| Dragging photos out of the Library browser (`desktop/core/file-drag.ts`, Electron `startDrag`) | POSIX paths; a drag needs a picture, so main has a fallback tile | Drive-letter paths with `\`, received as an Explorer file drop | POSIX paths (no Lightroom on Linux; file managers take the drop) |
| Mac system files (`.DS_Store`, `._`) | Made by Finder, and by the kernel for every file and folder the app writes on exFAT/FAT/SMB; the "Clean up Mac system files" setting removes the bookkeeping-only ones beside what the app placed, moved or created (library folders, records, stages) and in the folders it touched | Same setting, on by default: drives shared with a Mac carry them; `.ds_store` in any case is the same file | Same setting; only the exact name `.DS_Store` is removed (case-sensitive) |
| Release build | arm64 DMG | x64 MSI with branded dialogs, plus an x64 portable exe | Not released yet |
| Drive formats ([drive-formats.md](drive-formats.md)) | APFS, HFS+, exFAT, FAT RW; NTFS read only | NTFS, exFAT, FAT32 RW; no APFS, HFS+, ext4, Btrfs | ext4, Btrfs, exFAT, FAT, NTFS RW; HFS+ journaled read only; no APFS |
| Accepting a destination | Every destination is probed (write, flush, read back by SHA-256, rename, delete) before it is used, whatever driver mounts it | same | same |
| Record seal key | Per computer, listed in each drive's `store.json` ([shared-records.md](shared-records.md)) | Same | Same |
| Pause, then Continue an import (`PausedCopies` in `desktop/core/index.ts`, `desktop/import-resume.ts`) | The same job continues in this app session: its plan is kept while every card file has its planned identity, copies staged and not yet verified are read back and compared before they are published, files it published or found are not read again while their whole stat is unchanged, and History counts the whole job. Quitting removes the kept copies. Files written straight to their final names on exFAT are confirmed again (see Known gaps) | Same; on exFAT copies are staged, so all of it applies | Same as Windows |
| Clean up for a stopped or paused job (`findRunResidue`) | Only what the job made: receipts carrying its job id, its journals' scratch; a USB camera import makes nothing outside the destination | Same | Same |
| Same-name conflicts of an import (`ConflictBook` in `desktop/name-conflicts.ts`, `applyConflictChoices` in `desktop/core/name-conflicts.ts`) | A file whose planned name the library holds with the same bytes (size, first 64 KB, then SHA-256 of that pair) is listed, not copied; names that differ only by case are one name (APFS ignores case), and the library file is shown, set aside and given back under the name its folder lists | Same (NTFS and exFAT ignore case) | Same rule on a case-sensitive file system: the file under another case is found by `caseVariant` |
| Records folder identity | Inode (device numbers change per mount) | Volume serial `:` file id (a volume root's file id is 0) | Inode |

## Checklist for every change

Copy this into the pull request description:

```
- [ ] Shared logic is in desktop/core or desktop/renderer, not duplicated per OS
- [ ] Any process.platform branch handles darwin, win32 and linux
- [ ] New OS adapter exists for all three systems, or the gap is in docs/cross-platform.md
- [ ] Paths stored on disk use '/' (posixRelative); no drive letters or mount points as identity
- [ ] New strings in all four languages
- [ ] OS-dependent behavior is a feature in platform-features.ts, covered by every platform profile
- [ ] Tests pass on macOS arm64 and Windows x64; expected paths are separator-safe
- [ ] Built and smoke-tested on each released target: npm run package:mac:release (arm64) and npm run package:win:release (x64)
```

## Building and testing each platform

| Platform | Unit tests | Package |
| --- | --- | --- |
| macOS (arm64) | `npm test` | `npm run package:mac:release` → `Automatic-Photo-Importer-<version>-arm64.dmg` |
| Windows (x64) | `npm test` (per-file run is faster to read: `node --import tsx --test desktop/tests/<name>.test.ts`) | `npm run package:win:release` → `build/desktop/Automatic-Photo-Importer-<version>-x64.msi` and `…-x64-portable.exe` |
| Linux (planned) | `npm test` | `npm run package:linux` (development build only) |

The Windows installer's artwork and wording live in `Assets/Installer/`; regenerate the artwork with `python Scripts/make-installer-art.py` after changing the icon.

Hardware checks on each released target before a release: a card reader or mass-storage camera, a USB camera in MTP/PTP mode, an external destination drive, and Stop/resume during a copy.

## Known gaps

Keep this list current. Remove a line when the gap closes; add one, with the reason, when a change cannot reach every OS yet.

| Gap | Platforms | Notes |
| --- | --- | --- |
| Organizations and imports recorded on another system are listed, not acted on | All | Seals, store identity, names and paths travel with the drive ([shared-records.md](shared-records.md)): a journal recorded at `/Volumes/A006/photobackup` is found for `I:\photobackup` and listed as recorded there. But journals and receipts identify files by that system's inode or file id, which differ between macOS and Windows on exFAT, so it cannot be resumed, undone or finalized on the other system (or after a Windows drive letter change). Needs a file identity both systems can check (for example size, times and SHA-256) before any move relies on it. |
| Records folder identity on Linux exFAT | Linux | The kernel exFAT driver numbers inodes afresh on each mount, so a store's inode check (`storeIdentity`) would read a remounted exFAT drive as a copied folder. Needs a Linux identity that survives remounts before Linux is released. |
| Camera card slots on a Mac: matched by folder | macOS | ImageCaptureCore merges a two-card camera's cards under one DCIM and, on macOS 27, gives no PTP handle per file. The helper asks the camera over PTP for its storages (names, capacity, free space) and the folders on each, and places each catalog folder on its card by path, file count and a few sampled names and sizes (`Sources/CameraAdapters/StorageMap.swift`). Tried with a Nikon Z f with both slots filled: Slot 1 and Slot 2 listed apart, every file on exactly one. A folder that cannot be placed keeps the camera one source with the cards' capacity summed, so nothing is left out. |
| Camera details on Windows: not tried with a camera yet | Windows | The bridge now sends what the Mac helper does (`vendor`, `battery`, `serial`, `loading`, `problem: noCards`, and `unanswered` still-image USB devices), and the app lists a camera once in the background for its cards' contents, but this was checked against recorded and simulated device lists only. WPD's power level is assumed to be a percentage, as Microsoft's MTP driver reports it. The per-slot storage names of Canon, Sony, Fujifilm and OM bodies are not tried on hardware on either system. |
| USB cameras in MTP/PTP mode | Linux | No adapter yet. Nikon Z bodies only connect as MTP/PTP, and Fujifilm's "USB CARD READER" mode is MTP/PTP too, so these cameras need one. libgphoto2 (per-storage listing, ranged reads with `gp_camera_file_read`) suits the helper protocol better than a gvfs mount, which emulates random access by downloading whole files; a gvfs mount holds the camera and has to be unmounted first. Mass-storage cameras and card readers work. |
| Direct camera reads on macOS: no full import tried yet | macOS | The ImageCaptureCore helper (`Sources/CameraBridge`, `Sources/CameraAdapters`) lists files and reads them by range (`requestReadData(atOffset:length:)`) in the same JSONL protocol as the Windows bridge. Built and tried on a Mac with a Fujifilm X100VI (134 files) and a Nikon Z f (7,862 files): listing, range reads at about 60 MB/s, and `close`. A whole import from a USB camera on a Mac, files over 4 GB, and a Developer ID-signed (notarized) helper are not tried yet; a developer reports ImageCaptureCore finding no cameras from a Developer ID-signed binary while an ad-hoc one works. |
| Review thumbnails of USB camera files | macOS, Windows | A camera is no longer downloaded before Review, so its files have no copy on disk for the system's decoders: thumbnails and full details read from the camera are not built yet (the routing summary is). |
| "Created" date on copies | Linux | macOS sets Created through its helper and Windows with `SetFileTime`; Linux cannot set a file's birth time, so it keeps the copy time there. |
| Tests of symbolic links to files | Windows | Need Developer Mode; without it they skip with the reason (`needsFileSymlinks`). Folder links are tested everywhere: Windows uses a junction. |
| Tests of folder flushes | Windows | Windows has no folder flush (`DIRECTORY_SYNC_SUPPORTED`), so tests that count or fail `sync` on a folder skip there with that reason. |
| `heartbeat.test.ts` runs about 3.5 minutes | Windows | It passes. Windows timers stretch the simulated 20 ms drive delay to about 30 ms, and the deeper temp folder means more calls. |
| A file already in a library under another case, on a case-sensitive volume | Linux (and case-sensitive APFS) | `caseVariant` handles it, but the `library names` platform feature runs natively only where the tests run; until a Linux machine runs it, the Linux profile skips that part. |
| Drives a system cannot mount | Windows (APFS, HFS+, ext4, Btrfs), macOS (ext4, Btrfs) | Such a drive gets no drive letter or mount, so Settings › Devices › Drive formats cannot list it as connected; its format still appears under "All common formats" with the open-source options. |
| Continue after Pause, files written straight to exFAT | macOS | Files a paused job finished in place (exFAT on a Mac, written directly) are read once more on Continue to confirm them, card and library; staged copies (every other volume and system) are not. Needs the direct path to record what it verified the way the staged path does (`PausedCopies.checked`). |
| Organization journals of the other-files folder on Windows drive-letter changes | All | The other-files folder's moves are journaled with the folder holding the library as their source (`I:\` for `I:\photobackup`), so they share the existing gap above: undo needs the same system and drive place. |
| Preview pictures of RAW files and videos | Linux | Only JPEG and PNG get a preview picture (Electron's decoder); RAW previews fall back to the embedded JPEG, and videos have no poster frame yet. |
| Source card after a failed import | All | Can show "N of N files verified" for files that all failed; Activity shows the true counts. |
| Copy RAW / JPEG / Both in the row menu writes paths as plain text | All | The paths go to the system clipboard as text so the user can paste them in a shell or in Finder's Go to folder. For true "paste as file copy" in Finder / Explorer / a Linux file manager, main would have to write the native file pasteboard type (macOS `NSFilenamesPboardType` binary plist, Windows `CF_HDROP`, Linux `x-special/gnome-copied-files`). Drag out of a row (and the Drag to Lightroom handle) already copies the files themselves, so this limitation only applies to the context-menu Copy items. |
