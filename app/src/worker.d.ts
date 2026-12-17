type FetchBinding = { fetch(request: Request): Promise<Response> | Response };

declare const worker: {
  fetch(
    request: Request,
    env: {
      GIT_SHA?: string | undefined;
      APP_ENV: string;
      APP_DOOR_KEY?: string | undefined;
      ENGINE?: FetchBinding | undefined;
      PARTNER_APP?: FetchBinding | undefined;
      CLIENT_PORTAL?:
        | {
            fetch?(request: Request): Promise<Response> | Response;
            websiteRedirect?(slug: string): Promise<string | null>;
          }
        | undefined;
      MARKETING_INQUIRY?: FetchBinding | undefined;
      CLIENT_PORTAL_ORIGIN?: string | undefined;
      MARKETING_INQUIRY_ORIGIN?: string | undefined;
    },
  ): Promise<Response>;
};
export default worker;
