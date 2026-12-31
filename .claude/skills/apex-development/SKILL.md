---
name: apex-development
description: How Apex is written, tested and deployed in this Salesforce project (fflib layers, application factories, trigger handlers, mocks). Use whenever creating, changing, reviewing or debugging Apex here - classes, triggers, selectors, services, domains, LWC controllers, batch/queueable jobs, callouts or Apex tests - even if the user only describes the behavior ("when a case closes, do X") and never says "Apex".
---

# Apex development

This repo mixes real features with tutorial classes, some of them bad on purpose, so the nearest existing class is often a poor model. Use the ones named here.

| Building | Model to follow |
| --- | --- |
| Trigger + domain + service | `OpportunityTrigger`, `Opportunities`, `AccountProjectedValue_Service` |
| Service with interface | `Task_Service`, `Task_Service_Interface`, `Task_Service_Impl` |
| Selector | `Case_Selector`, `Account_Selector` |
| Domain | `Contacts`, `Cases` |
| Behavior that varies by record type | `Service_Desk_Service`, `Service_Desk_Application` |
| Data tests | `OpportunityTriggerHandler_Test` |
| Mocked unit tests | `Task_Service_Impl_Test`, `Case_Service_Test` |

## Before writing

1. Search `force-app` for an existing selector, service or handler for the object, and extend it instead of adding a second one.
2. Check the org for metadata that isn't in the repo. Most objects, fields, labels and triggers aren't. In particular, check for an existing trigger before adding one, because two triggers on one object run in no guaranteed order:
   `sf data query --use-tooling-api -q "SELECT Name, Status FROM ApexTrigger WHERE TableEnumOrId = 'Case'"`
3. Choose the amount of structure. Small, single-purpose logic can be a static service called from a handler, as in `AccountProjectedValue_Service`. Use the full fflib layers when the logic spans objects, needs swappable implementations, or belongs to a feature that already uses them.

Read [references/layers.md](references/layers.md) when writing a selector, service, domain, unit of work or LWC controller. Read [references/testing.md](references/testing.md) when writing tests.

## Conventions

- **Names:** `Case_Selector`, `Task_Service`, `Task_Service_Interface`, `Task_Service_Impl`, `CaseClosure_Controller`, `Case_Service_Test`. Domains are plural (`Cases`). Trigger handlers are `OpportunityTriggerHandler`. When extending a feature that names things differently, match that feature.
- **Every class** needs a `-meta.xml`; use API version 68.0 for new ones. Don't bump old classes in passing, since a version change can change behavior.
- **Sharing:** always declare it. Default to `with sharing`; selectors and domains can use `inherited sharing`. If `without sharing` or system mode is needed, say why in the class comment, as `AccountProjectedValue_Service` does.
- **Comments:** an ApexDoc `@description` on classes and public methods. Inline comments explain why, not what.
- **Formatting:** keep the indentation and brace style of a file you edit. Format new files with Prettier.
- **Don't edit** `fflib_*`, `UniversalMocker` or the Nebula Logger classes (`Logger*`, `Log*`, `Flow*Log*`). They are third-party code.

## Triggers

One trigger per object, containing only the handler call:

```apex
trigger CaseTrigger on Case (after insert, after update) {
    new CaseTriggerHandler().run();
}
```

The handler extends `TriggerHandler`, overrides the context methods it needs (`protected override void afterUpdate()`), works out which records are affected, and passes their Ids to a service. (`CaseTriggerHandler` already exists here with static methods and does not extend `TriggerHandler`; check how the org's trigger calls it before changing that.)

- In update contexts, compare with `Trigger.oldMap` and skip records whose relevant fields didn't change. This avoids needless DML and recursion.
- Remove `null` from Id sets built from optional lookups.
- `TriggerHandler.bypass('HandlerName')` skips a handler. There is no recursion limit unless the handler calls `setMaxLoopCount`.

## Queries, DML and security

- Bulkify: no SOQL, DML or callouts in loops, and assume 200 records.
- Use bind variables, and don't also escape the value. `String.escapeSingleQuotes` or `escapeHtml4` on a bound value changes the search text, so "O'Brien" and "AT&T" stop matching. `AccountMapController` and `AccountGeoService` have this problem; don't copy their `sanitizeInput`.
- Parts that can't be bound, such as a sort field from an LWC, must be checked against the object's describe or an allowed list.
- State the access mode in inline SOQL and DML: `WITH USER_MODE` / `update as user` for work done on the user's behalf, `WITH SYSTEM_MODE` / `as system` where users must not affect the result.
- fflib selectors check object access but **not field access** by default. Call `super(false, true, true)` in the constructor to enforce both. The unit of work checks neither when it commits.

## Errors and logging

- Services throw their own exception type (`public class NotificationException extends Exception {}`). Controllers turn those into `AuraHandledException`; see the controller section in `layers.md`.
- Don't catch an exception only to ignore it or write it to debug.
- To keep a record of an error, use Nebula Logger: `Logger.error('What failed', recordId, e); Logger.saveLog();`. Nothing is stored without `saveLog()`. It publishes platform events, which count as DML, so don't call it in a `cacheable=true` method.
- Remove temporary `System.debug` lines. Never debug whole records or request bodies, which can contain personal data.
- For callouts, use a Named Credential. `HaloStatsService` keeps its API key in a custom label, where any user can read it; don't repeat that.

## Check the work

Deploying changes the user's org, so validate first and deploy only when the user has asked for it:

```bash
sf project deploy start --dry-run -m ApexClass:My_Service -m ApexClass:My_Service_Test --test-level RunSpecifiedTests --tests My_Service_Test
sf project deploy start -m ApexClass:My_Service -m ApexClass:My_Service_Test
sf apex run test --tests My_Service_Test --result-format human --code-coverage --wait 10
```

Include every new dependency in the deploy (fields, permission sets, the changed `Application` class). A new field needs a permission set granting access, or users and user-mode queries won't see it.

Report what actually ran. If nothing was compiled against an org, say so.
