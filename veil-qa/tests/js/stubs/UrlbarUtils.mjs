// Stand-in for Firefox's UrlbarUtils.sys.mjs: only what VeilUrlbarProvider uses.
export class UrlbarProvider {}
export const UrlbarUtils = {
  PROVIDER_TYPE: { HEURISTIC: 1, PROFILE: 2, NETWORK: 3 },
  RESULT_TYPE: { URL: 1, SEARCH: 2, DYNAMIC: 3 },
  RESULT_SOURCE: { HISTORY: 1, SEARCH: 2, OTHER_LOCAL: 3 },
};
