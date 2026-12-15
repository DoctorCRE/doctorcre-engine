declare const worker: {
  fetch(
    request: Request,
    env: { GIT_SHA?: string; APP_ENV: string; PARTNER_APP?: { fetch(request: Request): Promise<Response> | Response } },
  ): Promise<Response>;
};
export default worker;
