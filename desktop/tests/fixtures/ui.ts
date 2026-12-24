/** Settings for tests that render a page or read an app state. The values are written out, so a new app default never
 * changes what these tests check; `changes` holds what one test is about. */
import {defaultPreferences} from '../../preferences';
import {freshOrganizeOptions} from '../../run-policy';
import type {AppState,Preferences} from '../../shared';

export const uiPreferences=(changes:Partial<Preferences>={}):Preferences=>({...defaultPreferences,language:'en',appearance:'system',textScale:1.25,accent:'coral',automatic:false,parallel:2,copyMode:'single',template:'{year}',mediaLayout:'flat',videoTemplate:'',unknownRules:{},...changes});

/** A whole app state: no cards, jobs or history, on a Mac, unless `changes` says otherwise. */
export const appState=(changes:Pick<AppState,'preferences'>&Partial<AppState>):AppState=>({sources:[],jobs:[],history:[],platform:'darwin',organizeOptions:freshOrganizeOptions(),...changes});
