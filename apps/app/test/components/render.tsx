import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { IntlProvider } from "use-intl";
import { en } from "~/i18n/messages";

/** Renders a component with the app's English messages, and a user to drive it. */
export function renderWithIntl(ui: ReactElement) {
  return {
    user: userEvent.setup(),
    ...render(
      <IntlProvider locale="en" messages={en} timeZone="UTC">
        {ui}
      </IntlProvider>,
    ),
  };
}
