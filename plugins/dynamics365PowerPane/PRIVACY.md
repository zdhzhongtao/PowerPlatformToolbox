# Form Workbench for Dataverse — Privacy Policy

Last updated: 2026-12-23

Form Workbench for Dataverse ("the extension") is a developer tool that runs entirely inside your browser.

## Data we collect

**None.** The extension has no analytics, no telemetry, no advertising, and no developer-operated servers. It does not collect, store, or transmit personal data, browsing history, form contents, or credentials to the publisher or any third party.

## How the extension uses permissions

- **`scripting` / `activeTab`**: used to inject and toggle the in-page workbench panel on tabs where you open or click the extension.
- **`storage`**: stores your panel visibility preferences locally in your browser profile (synced via your browser account if available). These settings never leave your browser sync.
- **Host permissions (`http://*/*`, `https://*/*`)**: the content script checks whether the current page is a model-driven app (Dynamics 365 / Dataverse) so the workbench button can be added to the navigation bar. All data requests made by workbench actions (e.g., FetchXML queries, user roles and teams) are sent **only** from your browser directly to the CRM organization that the current page is already connected to, reusing your existing session. Nothing is sent to the publisher.

## Third-party components

- jQuery (MIT License, bundled in `js/vendor/jquery.min.js`).
- The workbench is derived from the open-source CRM Power Pane project (MIT License, Copyright (c) 2018 Onur Menal) and has been independently rebranded and redesigned.

## Contact

Questions about this policy can be raised at:
https://github.com/zdhzhongtao/PowerPlatformToolbox/issues

Form Workbench is an independent tool and is not affiliated with or endorsed by Microsoft Corporation. Microsoft, Dynamics 365, and Dataverse are trademarks of Microsoft Corporation.
