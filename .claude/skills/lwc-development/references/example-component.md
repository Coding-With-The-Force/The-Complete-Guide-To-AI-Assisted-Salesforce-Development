# Example component: openCases

Contents: JavaScript · Template · Metadata · Jest test · Jest notes

An Account record page panel that lists open cases and closes the selected ones. The Jest tests and ESLint pass with this project's configuration. `OpenCases_Controller` is an example too and doesn't exist in the org.

## openCases.js

```js
import { LightningElement, api, wire } from "lwc";
import { refreshApex } from "@salesforce/apex";
import { ShowToastEvent } from "lightning/platformShowToastEvent";
import getOpenCases from "@salesforce/apex/OpenCases_Controller.getOpenCases";
import closeCases from "@salesforce/apex/OpenCases_Controller.closeCases";

const COLUMNS = [
  { label: "Case Number", fieldName: "CaseNumber" },
  { label: "Subject", fieldName: "Subject" }
];

export default class OpenCases extends LightningElement {
  @api recordId;

  columns = COLUMNS;
  cases = [];
  selectedIds = [];
  errorMessage = "";
  isSaving = false;
  wiredCases;

  @wire(getOpenCases, { accountId: "$recordId" })
  handleCases(result) {
    this.wiredCases = result; // refreshApex needs the whole result, not just data
    const { data, error } = result;
    if (data) {
      this.cases = data;
      this.errorMessage = "";
    } else if (error) {
      this.cases = [];
      this.errorMessage = this.getErrorMessage(error);
    }
  }

  get hasCases() {
    return this.cases.length > 0;
  }

  get isCloseDisabled() {
    return this.isSaving || this.selectedIds.length === 0;
  }

  handleRowSelection(event) {
    this.selectedIds = event.detail.selectedRows.map((row) => row.Id);
  }

  async handleClose() {
    this.isSaving = true;
    try {
      await closeCases({ caseIds: this.selectedIds });
      this.selectedIds = [];
      this.showToast("Success", "Cases closed", "success");
      await refreshApex(this.wiredCases);
    } catch (error) {
      this.showToast("Error", this.getErrorMessage(error), "error");
    } finally {
      this.isSaving = false;
    }
  }

  getErrorMessage(error) {
    const body = error?.body;
    if (Array.isArray(body)) {
      return body.map((e) => e.message).join(", ");
    }
    return body?.message || error?.message || "Unknown error";
  }

  showToast(title, message, variant) {
    this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
  }
}
```

## openCases.html

```html
<template>
  <lightning-card title="Open Cases" icon-name="standard:case">
    <div class="slds-p-horizontal_medium">
      <template lwc:if={errorMessage}>
        <p class="slds-text-color_error" role="alert">{errorMessage}</p>
      </template>
      <template lwc:elseif={hasCases}>
        <lightning-datatable
          key-field="Id"
          data={cases}
          columns={columns}
          selected-rows={selectedIds}
          onrowselection={handleRowSelection}
        ></lightning-datatable>
        <lightning-button
          label="Close Selected"
          variant="brand"
          class="slds-m-top_small"
          disabled={isCloseDisabled}
          onclick={handleClose}
        ></lightning-button>
      </template>
      <template lwc:else>
        <p>No open cases</p>
      </template>
    </div>
  </lightning-card>
</template>
```

## openCases.js-meta.xml

```xml
<?xml version="1.0" encoding="UTF-8" ?>
<LightningComponentBundle xmlns="http://soap.sforce.com/2006/04/metadata">
    <apiVersion>68.0</apiVersion>
    <isExposed>true</isExposed>
    <masterLabel>Open Cases</masterLabel>
    <description
  >Lists an Account's open cases and closes the selected ones.</description>
    <targets>
        <target>lightning__RecordPage</target>
    </targets>
    <targetConfigs>
        <targetConfig targets="lightning__RecordPage">
            <objects>
                <object>Account</object>
            </objects>
        </targetConfig>
    </targetConfigs>
</LightningComponentBundle>
```

## __tests__/openCases.test.js

```js
import { createElement } from "lwc";
import { refreshApex } from "@salesforce/apex";
import OpenCases from "c/openCases";
import getOpenCases from "@salesforce/apex/OpenCases_Controller.getOpenCases";
import closeCases from "@salesforce/apex/OpenCases_Controller.closeCases";

// Wired Apex: a test adapter with emit() and error()
jest.mock(
  "@salesforce/apex/OpenCases_Controller.getOpenCases",
  () => {
    const { createApexTestWireAdapter } = require("@salesforce/sfdx-lwc-jest");
    return { default: createApexTestWireAdapter(jest.fn()) };
  },
  { virtual: true }
);

// Imperative Apex: a plain mock function
jest.mock(
  "@salesforce/apex/OpenCases_Controller.closeCases",
  () => ({ default: jest.fn() }),
  { virtual: true }
);

jest.mock(
  "@salesforce/apex",
  () => ({ refreshApex: jest.fn(() => Promise.resolve()) }),
  { virtual: true }
);

const CASES = [{ Id: "500000000000001", CaseNumber: "1", Subject: "Help" }];

const flushPromises = () => new Promise(process.nextTick);

function createComponent() {
  const element = createElement("c-open-cases", { is: OpenCases });
  element.recordId = "001000000000001";
  document.body.appendChild(element);
  return element;
}

async function selectAndClose(element) {
  element.shadowRoot
    .querySelector("lightning-datatable")
    .dispatchEvent(
      new CustomEvent("rowselection", { detail: { selectedRows: CASES } })
    );
  await flushPromises();
  element.shadowRoot.querySelector("lightning-button").click();
  await flushPromises();
}

describe("c-open-cases", () => {
  afterEach(() => {
    while (document.body.firstChild) {
      document.body.removeChild(document.body.firstChild);
    }
    jest.clearAllMocks();
  });

  it("shows the wired cases", async () => {
    const element = createComponent();
    getOpenCases.emit(CASES);
    await flushPromises();

    const table = element.shadowRoot.querySelector("lightning-datatable");
    expect(table.data).toEqual(CASES);
    expect(getOpenCases.getLastConfig()).toEqual({
      accountId: "001000000000001"
    });
  });

  it("shows the Apex error message", async () => {
    const element = createComponent();
    getOpenCases.error({ message: "No access" });
    await flushPromises();

    const alert = element.shadowRoot.querySelector('[role="alert"]');
    expect(alert.textContent).toBe("No access");
  });

  it("closes the selected cases and refreshes the list", async () => {
    closeCases.mockResolvedValue(undefined);
    const element = createComponent();
    getOpenCases.emit(CASES);
    await flushPromises();

    await selectAndClose(element);

    expect(closeCases).toHaveBeenCalledWith({ caseIds: [CASES[0].Id] });
    expect(refreshApex).toHaveBeenCalledTimes(1);
  });

  it("shows an error toast when closing fails", async () => {
    closeCases.mockRejectedValue({ body: { message: "Locked" } });
    const element = createComponent();
    const toastHandler = jest.fn();
    element.addEventListener("lightning__showtoast", toastHandler);
    getOpenCases.emit(CASES);
    await flushPromises();

    await selectAndClose(element);

    expect(toastHandler.mock.calls[0][0].detail.message).toBe("Locked");
    expect(refreshApex).not.toHaveBeenCalled();
  });
});
```

## Jest notes

- Mock each Apex method you import, with `{ virtual: true }`. Use the test wire adapter for wired methods and a plain `jest.fn()` for imperative ones.
- `adapter.error({ message })` wraps its argument as `error.body`. For imperative calls, build the whole shape yourself: `mockRejectedValue({ body: { message } })`.
- Wait with `await flushPromises()` after every emit, event or click, because rendering is asynchronous.
- Base components are stubs in Jest. They render nothing, so assert on their properties (`table.data`) and trigger them by dispatching the event they would send.
- Listen for toasts as `lightning__showtoast`.
- For `getRecord` and other platform adapters, import the adapter and call `getRecord.emit(...)`; no mock is needed.
- With a debounce, use `jest.useFakeTimers()` and `jest.advanceTimersByTime(300)`. Fake timers also replace `process.nextTick`, so wait with `await Promise.resolve()` in those tests.
