export interface LocatorLike {
  fill(value: string): Promise<void>;
  click(): Promise<void>;
  selectOption(value: string): Promise<unknown>;
  first(): LocatorLike;
  waitFor(options?: object): Promise<void>;
}

export interface PageLike {
  goto(url: string): Promise<unknown>;
  fill(selector: string, value: string): Promise<void>;
  click(selector: string): Promise<void>;
  selectOption(selector: string, value: string): Promise<unknown>;
  waitForSelector(selector: string): Promise<unknown>;
  getByLabel(text: string, options?: { exact?: boolean }): LocatorLike;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): LocatorLike;
  getByText(text: string | RegExp, options?: object): LocatorLike;
  locator(selector: string, options?: object): LocatorLike;
  waitForLoadState(state: string): Promise<void>;
}

export declare const field: (page: PageLike, label: string) => LocatorLike;

export declare function submitFirstForm(page: PageLike): Promise<void>;

export declare function signIn(
  page: PageLike,
  appUrl: string,
  email: string,
  mailTo: (to: string, after: Date, subject: RegExp) => Promise<string | { Text: string } | null>,
  check: (cond: unknown, message: string) => void,
): Promise<void>;

export declare function openProgramForm(page: PageLike, appUrl: string): Promise<void>;

export declare function createSimpleProgram(
  page: PageLike,
  options: {
    appUrl: string;
    name: string;
    destinationUrl: string;
    percent: string | number;
    paysOn?: string;
    months?: string | number;
    holdDays: string | number;
  },
): Promise<void>;

export declare function addPartnerViaUI(
  page: PageLike,
  options: { appUrl: string; name: string; email: string; programId: string },
): Promise<void>;
