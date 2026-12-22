// The second service of the browser tests (e2e/standin_service.py): the shipped service, seeing a ready runtime from
// recorded values, running nothing. A test that needs what a ready installation shows uses it with
// `test.use({ baseURL: STAND_IN_URL })`; every other test keeps the ordinary service, which has no runtime.
export const STAND_IN_PORT = Number(process.env.SB_E2E_STANDIN_PORT ?? 8795 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0));
export const STAND_IN_URL = `http://127.0.0.1:${STAND_IN_PORT}`;
