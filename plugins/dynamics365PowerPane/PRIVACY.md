# Form Workbench for Dataverse — Privacy Policy

Last updated: 2026-12-23

Form Workbench for Dataverse ("the extension") is a developer tool that runs entirely inside your browser.

## Data we collect

**None.** The extension has no analytics, no telemetry, no advertising, and no developer-operated servers. It does not collect, store, or transmit personal data, browsing history, form contents, or credentials to the publisher or any third party.

## How the extension uses permissions

- **`activeTab` / `scripting`**: used only after you click the extension's toolbar icon, to inspect whether the current tab is a Dynamics 365 / Dataverse page and to inject the workbench overlay (a fixed-position panel) on demand. Nothing is injected into, or read from, any page until you click the icon. The extension requests **no host permissions** and runs **no always-on content scripts**.
- **`storage`**: stores your panel preferences (which actions to show, interface language) and any custom commands you create. These settings stay in your browser (synced via your browser account if available) and never leave it.
- **`sidePanel` / `contextMenus` / `commands`**: register the optional "Open Form Workbench side panel" item on the extension icon's context menu, the optional side panel entry and keyboard shortcuts (Alt+Shift+G / Alt+Shift+S), and show the companion side panel, which lists the workbench actions and runs the selected action on the active tab using the same on-demand injection as the toolbar icon.
- **Extended developer tools (all zero extra permissions)**: JSON tree viewer, OptionSet inspector, Plugin Trace Log viewer, OData Playground, inline All Fields PATCH, Form Events & JS library inspector, Record Audit history, Record Access diagnostics, Environment & Context panel, Environment Variables, Solution Layers, Table metadata (including table types & formula columns), Code snippets, Grid / View tools, Smart Mock Fill, Working Solution & Solutions switcher (with Publish All), Model-Driven App & Table Designers, Security & PPAC Hub, Cloud Flows scanner, Plugin Steps & Images, Modern Commands, Recycle Bin, Custom API Console, Record Diff and ALM Self-Check all run inside the CRM page of the current tab and call only the CRM Web API endpoints of that same organization with your existing session. Preferences such as pinned actions, theme, working solution, environment badges and impersonation favorites (user GUIDs you choose to save) are stored in your browser only. Write-capable tools (inline PATCH, OData POST/PATCH/DELETE, Environment Variable updates, Publish All, Plugin Step enable/disable, Recycle Bin restore and Custom API invocation) always require your explicit confirmation or direct click first.
- **Data requests**: all records, metadata and FetchXML data shown by workbench actions are requested by your browser directly from the CRM organization the current tab is already connected to, reusing your existing session. Nothing is sent to the publisher.
- **Custom commands**: JavaScript snippets you add on the options page are stored locally in your browser and run only in the page context of the CRM tab when you click them.

## Third-party components

- jQuery (MIT License, bundled in `js/vendor/jquery.min.js`).
- The workbench is derived from the open-source CRM Power Pane project (MIT License, Copyright (c) 2018 Onur Menal) and has been independently rebranded and redesigned.

## Contact

Questions about this policy can be raised at:
https://github.com/zdhzhongtao/PowerPlatformToolbox/issues

Form Workbench is an independent tool and is not affiliated with or endorsed by Microsoft Corporation. Microsoft, Dynamics 365, and Dataverse are trademarks of Microsoft Corporation.
