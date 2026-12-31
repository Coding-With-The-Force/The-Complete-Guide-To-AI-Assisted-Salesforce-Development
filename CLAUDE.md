# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Salesforce DX project (API 68.0, no namespace) holding a partial copy of a long-lived org. It mixes many independent tutorial/demo classes and LWCs with a few real features and vendored libraries. Many classes are deliberate teaching examples, including intentionally bad ones (`OpenClosed_BadExample`, `No_SoC_Class`), so don't treat an arbitrary class as the house style or "fix" the bad examples unprompted. The `apex-development` and `lwc-development` skills name the models to follow and hold the coding conventions.

**The org has much more metadata than the repo.** Local source is mostly Apex classes and LWCs, plus one trigger, one Account field, and a few permission sets, tabs and FlexiPages. The code also references custom objects, custom metadata types (`*__mdt`), custom labels, static resources, and Nebula Logger objects that are not here. A missing definition locally does not mean it doesn't exist: check the org or retrieve it. For the same reason, a deploy to a fresh scratch org will fail.

## Commands

Run from the repo root. `npm install` is needed before any npm script.

```bash
# Deploy / retrieve specific metadata (uses the default org set in .sf/config.json)
sf project deploy start --dry-run -m ApexClass:MyClass       # validate only
sf project deploy start -m ApexClass:MyClass -m ApexClass:MyClass_Test
sf project deploy start -d force-app/main/default/lwc/myComponent
sf project retrieve start -m CustomObject:Log__c

# Apex tests run in the org, so deploy first
sf apex run test --tests MyClass_Test --result-format human --code-coverage --wait 10
sf apex run test --tests MyClass_Test.someMethod --result-format human --wait 10

# Anonymous Apex
sf apex run -f scripts/apex/backfillProjectedValue.apex

# LWC (local)
npm run test:unit
npm run test:unit -- -- path/to/component.test.js            # single file; both "--" are needed
npx eslint "force-app/main/default/lwc/myComponent/**/*.js"
npx prettier --check path/to/file
```

- Deploying changes the user's org, so deploy only when asked. A PreToolUse hook (`.claude/hooks/block-prod-deploy.mjs`) blocks deploys to production or unidentifiable orgs; dry runs are allowed.
- `npm run lint` covers every LWC and already fails with over 100 errors in old demo components. Lint only the components you change.
- The project folder is not currently a git repository, so there is no undo: back up files before large edits. If git is initialized, the Husky pre-commit hook runs Prettier (including Apex and XML), ESLint and related Jest tests on staged files. Much existing code isn't Prettier-formatted, so committing a small edit can reformat the whole file.

## Apex architecture

**Vendored, do not modify:**
- `fflib_*`: Apex Common and Apex Mocks
- Nebula Logger: `Logger`, `Log*`, `Flow*LogEntry`, `FlowLogger`, `RelatedLogEntriesController`, and the `logViewer` / `relatedLogEntries` LWCs
- `UniversalMocker`

**fflib layering.** The layered features go controller → service → selector/domain → unit of work, resolved through static factories on an application class:
- `Application` is the main registry (`UOW`, `service`, `serviceByRecordType`, `selector`, `domain`). New services, selectors and domains must be registered in its maps or `newInstance` throws at runtime. The UOW list order is the DML order, parents first.
- Several features have their own registry instead: `Helpdesk_Application`, `CaseNotificationApplication`, `TaskManagerApplication`, `HaloStatsApplication`, `Service_Desk_Application`, `Character_Counting_Component_Application`. Check which one a feature actually calls. `HaloStatsController` resolves through `Application`, although its service and selector are registered only in `HaloStatsApplication`.
- Services come in a static facade + interface + impl form (`Task_Service` → `Task_Service_Interface` → `Task_Service_Impl`), which is the best-commented reference for the full pattern. Newer services such as `AccountGeoService` are a single class registered against itself.
- Domain classes (`Cases`, `Contacts`, `Accounts`) need an inner `Constructor` class implementing `fflib_SObjectDomain.IConstructable`. `DomainObject`, which `Accounts` extends, adds record type filtering to the fflib base.
- `ServiceFactory` extends the fflib factory to swap implementations by the running user's custom permissions, driven by `Service_By_User_Type__mdt`.

**Triggers.** There are several styles, so check what a handler extends before editing:
- `OpportunityTriggerHandler` and `Case_Trigger_Handler` extend `TriggerHandler` (context methods, `run()`, loop limits, bypass). `OpportunityTrigger` is the only trigger whose source is in the repo.
- `CaseTriggerHandler` (static methods; not the same class as `Case_Trigger_Handler`) and `OrderTriggerHandler` (own `run()`) do not extend it.
- The domain classes use fflib's domain trigger handling; Nebula uses `LoggerSObjectHandler`.

**Projected opportunity value.** `OpportunityTrigger` → `OpportunityTriggerHandler` → `AccountProjectedValue_Service` maintains `Account.Projected_Opportunity_Value__c`, the total of open and Closed Won amounts in the Account's currency. The service deliberately runs `without sharing` in system mode and locks Accounts before summing. It requires a multi-currency org (`CurrencyIsoCode`, `CurrencyType`). Use the backfill script above for existing data.

**Contact and Lead maps.** `contactMap` and `leadMap` each have a thin controller, tab, FlexiPage and access permission set, and share the marker-building LWC module `c/mapMarkerBuilder`, so a change there affects both. `accountMap` is separate: it uses `AccountMapController` → `AccountGeoService` and builds its own markers.

## Tests

- Apex test naming varies (`X_Test`, `XTest`, `X_Tests`); search for all three.
- Apex mocks are injected through the application factories, e.g. `Application.service.setMock(Interface.class, mock)` or `Application.selector.setMock(mock)`. Set the mock on the same registry the code under test uses.
- Both `fflib_ApexMocks` and `UniversalMocker` are in use; follow whichever the existing test uses.
- Only `accountList`, `contactList`, `contactMap` and `leadMap` have Jest tests. The `jest*` demo components have none.

## Agent workflow files

`/build-story` runs the architect, developer and QA agents in `.claude/agents/`, which hand work over through `.claude/stories/<timestamp>-<name>/`. Those folders, and `.claude/refactor-backups/` from `/refactor-to-fflib`, hold copies of source files: don't mistake them for live code when searching.
