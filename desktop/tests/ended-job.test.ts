import { freshOrganizeOptions } from '../run-policy';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../renderer/i18n';
import type { AppState, Job } from '../shared';
import { defaultPreferences } from '../preferences';

const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout: 'flat', videoTemplate: '', unknownRules: {} };
const card = { id: 'card', name: 'Card', path: '/Volumes/CARD', transport: 'storage' as const, selected: true, total: 300e9, free: 50e9 };
const space = [{ needed: 218.2e9, free: 400e9, existing: 0, existingFiles: 0, newFiles: 43539 }];
/** A job that ended with an error only because of cleanup leftovers, after every file was verified. */
const verifiedError = (over: Partial<Job> = {}): Job => ({ id: 'j', source: card, phase: 'error', errors: [], backup: false, space, fraction: 0.9, startedAt: new Date().toISOString(), progress: { phase: 'verifying', completed: 43539, total: 43539, bytes: 0, totalBytes: 167e9, speed: 0, file: '' }, ...over });
const render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: child }));
const desk = async (jobs: Job[]) => {
  const { ImportDesk } = await import('../renderer/RootApp');
  return render(createElement(ImportDesk, { state: { preferences, sources: [card], jobs, history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }));
};

test('a job that ended with every file verified is 100%, on the card and in the header', async () => {
  const { cardFraction, allVerified, jobFinished } = await import('../renderer/progress');
  for (const phase of ['error', 'stopped', 'complete'] as const) {
    const job = verifiedError({ phase });
    assert.equal(cardFraction(job), 1, phase);
  }
  assert.ok(allVerified(verifiedError()));
  assert.ok(jobFinished(verifiedError()));
  // Not every file verified, a failed file, or a job still running: not 100%
  for (const job of [verifiedError({ progress: { ...verifiedError().progress!, completed: 43538 } }), verifiedError({ progress: { ...verifiedError().progress!, failed: 2 } }), verifiedError({ phase: 'verifying' })])
    assert.equal(cardFraction(job), 0.99, 'its step is at its end, but the job is not finished');
  assert.ok(!jobFinished(verifiedError({ progress: { ...verifiedError().progress!, failed: 2 } })));
});

test('the card and the header read 100% and Verified-style finished state for such a job', async () => {
  const page = await desk([verifiedError()]);
  assert.match(page, /100%/);
  assert.doesNotMatch(page, /99%/);
  const { ImportDashboard } = await import('../renderer/RootApp');
  const dashboard = render(createElement(ImportDashboard, { state: { preferences, sources: [card], jobs: [verifiedError()], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {} }));
  const total = dashboard.slice(dashboard.indexOf('data-testid="total-progress"'));
  assert.match(total, /100%/);
  assert.doesNotMatch(total.slice(0, 600), /99%/);
});

test('the header is not finished while a job ended short of 100%', async () => {
  const { ImportDashboard } = await import('../renderer/RootApp');
  const other = { ...card, id: 'other', name: 'Other' };
  const unfinished = verifiedError({ id: 'k', source: other, progress: { phase: 'copying', completed: 10, total: 100, bytes: 1e9, totalBytes: 1e10, speed: 0, file: '' }, fraction: 0.3 });
  const dashboard = render(createElement(ImportDashboard, { state: { preferences, sources: [card, other], jobs: [verifiedError(), unfinished], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {} }));
  const total = dashboard.slice(dashboard.indexOf('data-testid="total-progress"'));
  assert.doesNotMatch(total.slice(0, 600), /100%/);
});

test('no step is marked as an error when every file was verified', async () => {
  const { sourceStepStates } = await import('../renderer/RootApp');
  assert.deepEqual(sourceStepStates(verifiedError(), undefined, false, false), ['done', 'done', 'done']);
  assert.deepEqual(sourceStepStates(verifiedError({ phase: 'stopped' }), undefined, false, true), ['done', 'done', 'skipped']);
  assert.deepEqual(sourceStepStates(verifiedError({ progress: { ...verifiedError().progress!, completed: 5 } }), undefined, false, false), ['done', 'done', 'error']);
  const page = await desk([verifiedError()]);
  assert.doesNotMatch(page, /data-state="error"/);
});

test('the space a job needs shows only while it is queued or running', async () => {
  const needs = /data-testid="source-space"/;
  assert.match(await desk([verifiedError({ phase: 'queued', progress: undefined })]), needs);
  assert.match(await desk([verifiedError({ phase: 'copying', progress: { phase: 'copying', completed: 1, total: 2, bytes: 1, totalBytes: 2, speed: 0, file: '' } })]), needs);
  for (const phase of ['complete', 'error', 'stopped'] as const) assert.doesNotMatch(await desk([verifiedError({ phase })]), needs, phase);
});

// Seen 2026-11-01 on Windows: imports whose every file failed left their cards reading "40 of 43 files verified · 93%" and
// "46 of 46 files verified · 100%" (the last progress event), while History read "0 copied · 0 verified · 43 errors".
const failedImport = (completed: number, total: number, errors: number) => verifiedError({ id: `f${total}`, progress: { phase: 'verifying', completed, total, bytes: 0, totalBytes: 1e9, speed: 0, file: '' }, importResult: { copied: 0, skipped: 0, planned: total, errors } });
test('an import whose files all failed shows its result on the card, as History does, not the last step count', async () => {
  const { cardFraction, allVerified, jobFinished } = await import('../renderer/progress');
  for (const job of [failedImport(40, 43, 43), failedImport(46, 46, 46)]) {
    assert.ok(!allVerified(job) && !jobFinished(job), 'no file was verified');
    assert.equal(cardFraction(job), 0);
    const page = await desk([job]);
    assert.doesNotMatch(page, /files verified/);
    assert.doesNotMatch(page, /93%|100%|>Verified</);
    assert.match(page, /0 copied · 0 already in the backup/);
    assert.match(page, new RegExp(`${job.importResult!.errors} errors`));
    assert.match(page, />0%</);
  }
});

test('an import that ended with errors after some copies shows how many are in the backup', async () => {
  const { cardFraction } = await import('../renderer/progress');
  const job = verifiedError({ progress: { phase: 'verifying', completed: 43, total: 43, bytes: 0, totalBytes: 1e9, speed: 0, file: '' }, importResult: { copied: 30, skipped: 3, planned: 43, errors: 10 } });
  assert.equal(cardFraction(job), 33 / 43);
  const page = await desk([job]);
  assert.match(page, /30 copied · 3 already in the backup/);
  assert.match(page, /10 errors/);
  assert.match(page, />76%</);
  // Every file verified and only cleanup leftovers failed: still finished.
  const leftovers = verifiedError({ importResult: { copied: 43539, skipped: 0, planned: 43539, errors: 1 } });
  assert.equal(cardFraction(leftovers), 1);
  assert.match(await desk([leftovers]), /100%/);
});

test('an import with quick matches says how many files were not read in full, never that it is verified', async () => {
  const progress = { phase: 'verifying' as const, completed: 30, total: 43, bytes: 0, totalBytes: 1e9, speed: 0, file: '' };
  const mixed = { progress, importResult: { copied: 30, skipped: 13, quick: 13, planned: 43, errors: 0 } };
  const page = await desk([verifiedError({ ...mixed, phase: 'complete', errors: [] })]);
  assert.match(page, /30 copied · 13 already in the backup/);
  assert.match(page, /data-testid="quick-matched">13 not read in full</);
  assert.doesNotMatch(page, />Verified<|files verified/);
  assert.match(page, />100%</);
  // The same import with every file compared by checksum is verified, as before.
  assert.match(await desk([verifiedError({ ...mixed, phase: 'complete', errors: [], importResult: { copied: 30, skipped: 13, planned: 43, errors: 0 } })]), />Verified</);
  // Ended with errors: the files not read in full are named too.
  const failed = await desk([verifiedError({ ...mixed, importResult: { copied: 30, skipped: 3, quick: 3, planned: 43, errors: 10 } })]);
  assert.match(failed, /30 copied · 3 already in the backup/);
  assert.match(failed, />3 not read in full</);
  assert.match(failed, /10 errors/);
});

test('the Verifying step is not ticked when nothing was copied and quick match took files', async () => {
  const { sourceStepStates } = await import('../renderer/RootApp');
  const states = (importResult: { copied: number; skipped: number; quick?: number }) => sourceStepStates(verifiedError({ phase: 'complete', errors: [], importResult: { ...importResult, planned: importResult.copied + importResult.skipped, errors: 0 } }), undefined, false, false);
  assert.deepEqual(states({ copied: 0, skipped: 5, quick: 5 }), ['done', 'done', 'skipped']);
  assert.deepEqual(states({ copied: 0, skipped: 5, quick: 4 }), ['done', 'done', 'skipped'], 'one was read in full as a spot check');
  assert.deepEqual(states({ copied: 2, skipped: 3, quick: 3 }), ['done', 'done', 'done'], 'the two copies were verified');
  assert.deepEqual(states({ copied: 0, skipped: 5 }), ['done', 'done', 'done']);
});

test('the review sets apart files that quick match took without reading them in full', async () => {
  const { ReviewPanel } = await import('../renderer/RootApp');
  const entry = (id: string, over: object) => ({ id, source: `/Volumes/CARD/${id}.JPG`, destination: `/b/${id}.JPG`, size: 1e6, kind: 'Photo' as const, family: id, skip: true, ...over });
  const review = { id: 'r', source: card, backup: false, kind: 'import' as const, plans: [{ source: card.path, root: '/b', rootIdentity: '', entries: [entry('A', { quick: true }), entry('B', { digest: 'a'.repeat(64) }), entry('C', { skip: false })] }] };
  const page = render(createElement(ReviewPanel, { state: { preferences, sources: [card], jobs: [], history: [], platform: 'darwin', review } as unknown as AppState, act: () => {}, inspect: () => {} }));
  assert.match(page, />1 copies to write</);
  assert.match(page, />1 already verified</);
  assert.match(page, />1 matched, not read in full</);
  const row = (name: string) => page.match(new RegExp(`<tr>(?:(?!</tr>).)*/Volumes/CARD/${name}.*?</tr>`))![0];
  assert.match(row('A'), /Keep matched/); assert.match(row('A'), />Not read in full</); assert.doesNotMatch(row('A'), /erified|Computed during copy/);
  assert.match(row('B'), /Keep verified/); assert.match(row('B'), />aaaaaaaaaaaa…</);
  assert.match(row('C'), />Computed during copy</);
});
