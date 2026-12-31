---
name: lwc-development
description: How Lightning Web Components are written and tested in this Salesforce project (structure, Apex wiring, error handling, datatables, Jest). Use whenever creating, changing, reviewing or debugging an LWC here - its HTML, JS, CSS, js-meta.xml or Jest tests - and for requests for Salesforce UI such as a record page panel, form, table, modal or Experience Cloud page, even if the user never says "LWC".
---

# LWC development

Most components in this repo are small tutorial demos from 2021–22, so the nearest one is often a poor model. For new work, start from [references/example-component.md](references/example-component.md): a complete component with wired and imperative Apex, plus Jest tests.

For specific features, look at:

| Need | Component |
| --- | --- |
| Form with validation and file upload, Experience Cloud | `fellowshipApplicationForm` |
| Paged, searchable list with `refreshApex` | `taskmanager2` |
| App Builder properties, custom labels, `lightning-map` | `accountMap` |
| Custom datatable cell types | `enhancedDataTable`, `datatablePicklistCell` |
| Sorting, searching or keeping selection in a datatable | `datatableUtils` |
| One record's fields without Apex | `quick_tip_lwc` |

Don't edit `logViewer` or `relatedLogEntries`; they belong to Nebula Logger.

## Before writing

1. Check whether a base component or Lightning Data Service (`lightning-record-form`, `getRecord`, `updateRecord`) covers it. They handle field access, layouts and refreshing without any Apex.
2. If Apex is needed, use the `apex-development` skill for the controller.
3. Check the org for custom labels and static resources the component refers to. They aren't in this repo, so a missing local file doesn't mean they're missing.

## Conventions

- **Names:** camelCase folders (`accountMap` → `<c-account-map>`), not the older `snake_case`. The class is the same name in PascalCase. Handlers are `handleX`; boolean getters are `isX` / `hasX`.
- **Formatting:** new files follow Prettier (2 spaces, double quotes). In an existing file, keep its style so the diff shows only your change.
- **Order in the class:** `@api` properties, state, wires, lifecycle hooks, getters, handlers, helpers. Constants such as `COLUMNS` go above the class.
- **`@track`:** leave it out. Fields are already reactive; it's only needed when you mutate inside an object or array, and replacing the value (`this.items = [...this.items, item]`) is clearer.
- **Conditionals:** `lwc:if` / `lwc:elseif` / `lwc:else`, not the older `if:true`. Templates can't evaluate expressions, so use a getter.
- **Styling:** SLDS classes and base components first, a CSS file only for what they can't do. `fellowshipApplicationForm` is fully custom because it's a public branded page.
- **Labels:** give every input a `label`. Use custom labels where the component already does, or when the text needs translating.
- **`js-meta.xml`:** API version 68.0 for new components, with `masterLabel` and `description`. List only the targets it works on, and restrict record pages with `<objects>` when it's object-specific.

## Working with Apex

- **Reading:** use `@wire` with a `cacheable=true` method and reactive parameters (`"$recordId"`). It reruns when a parameter's value changes. Assigning the same value does nothing, which is why `accountMap`'s "Clear Filters" doesn't reload its data.
- **Writing, or on demand:** `async`/`await` in `try/catch/finally`, with a busy flag that disables the button and is cleared in `finally`.
- **After a write:** call `refreshApex` with the stored wire *result*, not its `data`. Calling a cacheable method again imperatively can return the old cached list, as `taskManager` risks.
- **Lightning Data Service** doesn't know about records changed in Apex. Call `notifyRecordUpdateAvailable([{ recordId }])` so the rest of the page updates.
- Wired data is read-only. Copy it before changing or sorting it.
- When a search box drives a call, debounce it by about 300 ms.

## Errors

- Handle the error of every wire and every promise, and show it to the user. Many demos only `console.log`, which hides failures.
- Apex errors are in `error.body.message`, while Lightning Data Service can return an array in `error.body`. `getErrorMessage` in the example handles both. There's no shared helper for it yet; if a second component needs one, suggest a small utility module.
- Use a toast for the result of an action, and inline text for load and validation errors. Toasts don't appear on Experience Cloud LWR sites, so use inline messages there.
- Remove `console.log` before finishing.

## Lifecycle and events

- `renderedCallback` runs on every render. Guard one-time work such as `loadScript` with a flag, and handle its rejection.
- Clean up timers, window listeners and subscriptions in `disconnectedCallback`.
- Don't assign to an `@api` property inside the component; copy it to a private field.
- Event names are lowercase with no `on` prefix, with data in `detail`. Set `bubbles` and `composed` only when the event has to cross component boundaries, as `datatablePicklistCell` does to get out of the datatable.
- Query elements with `this.template.querySelector`, never by `id`, which is rewritten at runtime. Use `data-*` attributes.

## Check the work

Jest and ESLint run locally. If `node_modules` is missing, run `npm install` first.

```bash
npm run test:unit -- -- force-app/main/default/lwc/myComponent/__tests__/myComponent.test.js
npx eslint "force-app/main/default/lwc/myComponent/**/*.js"
npx prettier --check "force-app/main/default/lwc/myComponent/**/*.{js,html,css,xml}"
```

Add a Jest test for new components, and for logic you change in old ones. No component has tests yet, so there's nothing nearby to copy; use the example. Cover data shown, empty state, load error, and the success and failure of each action.

Deploying changes the user's org, so do it only when asked, and deploy the Apex first or together: `sf project deploy start -m ApexClass:My_Controller -m LightningComponentBundle:myComponent`. Jest doesn't prove the component works on a page, so say if it hasn't been seen in the org.
