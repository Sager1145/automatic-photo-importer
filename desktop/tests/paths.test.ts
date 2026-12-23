import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basename, commonParent, driveName, parentOf, within } from '../paths';

test('within: the root itself and its descendants, in either separator', () => {
  assert.equal(within('/Volumes/A/photos', '/Volumes/A'), true);
  assert.equal(within('/Volumes/A', '/Volumes/A'), true);
  assert.equal(within('/Volumes/AB/photos', '/Volumes/A'), false, 'a shared name prefix is not containment');
  assert.equal(within('C:\\Photos\\2026', 'c:\\photos'), true, 'Windows-style paths compare case-insensitively');
  assert.equal(within('D:\\Photos', 'C:\\Photos'), false);
  assert.equal(within('/a/b/', '/a/'), true, 'trailing separators do not matter');
  assert.equal(within('a/b.jpg', 'a'), true);
  assert.equal(within('a/b.jpg', ''), true, 'an empty root is the whole relative library');
  assert.equal(within('../outside.jpg', ''), false, 'a climbing path escapes an empty root');
  assert.equal(within('/a/../b/c', '/b'), true, 'dot segments resolve lexically');
  assert.equal(within('./a/b', 'a'), true);
  assert.equal(within('/a/b', 'a'), false, 'absolute and relative never contain each other');
});

test('driveName: the mounted volume, else the fallback, else the last segment', () => {
  assert.equal(driveName('/Volumes/A006/photobackup/2022'), 'A006');
  assert.equal(driveName('/Volumes/A006/photobackup', 'photobackup'), 'A006');
  assert.equal(driveName('/Users/me/Pictures', 'Pictures'), 'Pictures');
  assert.equal(driveName('gphoto2://usb:001,004', 'NIKON Z F'), 'NIKON Z F');
  assert.equal(driveName('/Users/me/Pictures'), 'Pictures');
  assert.equal(driveName('E:\\photobackup\\2022'), '2022');
});

test('commonParent: the folder holding both backup roots', () => {
  assert.equal(commonParent('/Volumes/A/photos', '/Volumes/A/videos'), '/Volumes/A');
  assert.equal(commonParent('/Volumes/A/photos/raw', '/Volumes/A/videos'), '/Volumes/A');
  assert.equal(commonParent('/Volumes/A/photos', '/Volumes/B/videos'), '/Volumes');
  assert.equal(commonParent('/photos', '/videos'), '/');
  assert.equal(commonParent('photos/raw', 'videos'), undefined);
  assert.equal(commonParent('/a/photos', 'relative/videos'), undefined);
});

test('basename and parentOf keep the path separator style', () => {
  assert.equal(basename('/Volumes/A006/DCIM/100CANON/DSC_0001.NEF'), 'DSC_0001.NEF');
  assert.equal(basename('C:\\Photos\\DSC_0001.NEF'), 'DSC_0001.NEF');
  assert.equal(parentOf('/a/b/c.jpg'), '/a/b');
  assert.equal(parentOf('C:\\a\\b.jpg'), 'C:\\a');
});
