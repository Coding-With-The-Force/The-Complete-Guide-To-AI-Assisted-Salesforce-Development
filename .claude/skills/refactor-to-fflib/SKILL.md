---
name: refactor-to-fflib
description: Refactor an existing Apex class to use the Apex Common (fflib) library - selectors, services, domains and unit of work - without changing its behavior.
argument-hint: <ClassName or path> [extra instructions]
disable-model-invocation: true
---

# Refactor an Apex class to Apex Common

Request: $ARGUMENTS

The first word is the class to refactor, as a name (`TaskController`), file name or path. Anything after it is extra instruction, such as "plan only" or "selectors only", and takes priority over the steps below. If the request is empty, ask which class to refactor and stop.

The goal is the same behavior in a better structure. Callers, LWCs and users should not notice the change.

## 1. Load the conventions

Invoke the `apex-development` skill, then read its `references/layers.md` and `references/testing.md`. They define the naming, registration, layer and test patterns to use here. This file covers only what is specific to refactoring.

## 2. Understand the class

1. Find the class in `force-app/main/default/classes`. If it isn't there, list close matches and stop. Don't guess between them.
2. Stop and explain if it is:
   - vendored code (`fflib_*`, `UniversalMocker`, Nebula Logger);
   - a test class: offer to refactor the class it tests instead;
   - already layered properly, or without any SOQL, DML or business logic to move. Say so rather than adding layers for their own sake.

   If it is a deliberate bad example (`OpenClosed_BadExample`, `No_SoC_Class`), ask before changing it.
3. Read the whole class and its tests (`X_Test`, `XTest`, `X_Tests`).
4. Find everything that uses it: other Apex, triggers, and LWC imports (`@salesforce/apex/ClassName.method`). Flows, Aura components, Visualforce pages and scheduled jobs in the org may also call it, and they aren't in this repo.
5. Find the selectors, services, domains and application registry that already exist for the objects involved. Extend those instead of creating a second one.

## 3. Plan

Post a short plan before editing:

- where each query, DML statement and block of logic will go;
- files to create and files to change, including registry entries;
- any behavior that can't be kept exactly, and any bug you noticed.

| In the class now | Moves to |
| --- | --- |
| SOQL | A method on the object's selector |
| Several DML statements, or parent and child records | A unit of work in the service |
| One DML statement on one object | Stays plain DML in the service |
| Business process or orchestration | Service |
| Validation, defaulting or calculation on one object's records | Domain, if there is enough to justify one |
| `@AuraEnabled`, REST, invocable, batch or queueable entry point | Stays in the original class, which delegates to the service |

Use only the layers the class needs. Don't create an empty domain, or an interface that will have a single implementation and no need for one.

Then continue without waiting for approval, unless the user asked for a plan only, or the refactor would change a public signature or observable behavior. In those cases, stop and ask.

## 4. Refactor

If the project isn't under git, first copy every file you will change to `.claude/refactor-backups/<ClassName>-<yyyyMMdd-HHmmss>/`, since there is no other way to undo.

Keep the original class name and its `public`, `global`, `@AuraEnabled`, `@InvocableMethod` and `@RestResource` signatures. LWCs, Flows and scheduled jobs refer to them by name. Keep `cacheable` settings and exception types too.

These are the places where moving to fflib silently changes behavior:

- **Fields:** a selector returns only its base fields plus those added with `selectField`. Compare every field the old query returned with the new one, including relationship fields, or callers fail with "SObject row was retrieved via SOQL without querying the requested field".
- **Order and limit:** `newQueryFactory()` applies the selector's `getOrderBy()`. Set the original ordering and limit explicitly.
- **Object and field access:** selectors check object access by default, which the old query may not have done. Existing selectors differ in what they enforce, so check the constructor. Don't change an existing selector's constructor, because that affects its other callers.
- **Sharing:** `fflib_SObjectSelector` is `with sharing`, so inherited methods such as `selectSObjectsById` always respect sharing. If the original ran `without sharing` or in system mode, keep that in a dedicated selector method in a class with the right declaration, and comment on why.
- **DML mode:** the unit of work uses plain `insert` and `update`. If the original used `as user`, `Database.insert(records, false)` or `DMLOptions`, keep that DML as it is, or pass a custom `fflib_SObjectUnitOfWork.IDML` to `UOW.newInstance`.
- **Transactions:** `commitWork()` rolls back everything on failure, whereas separate DML statements inside a `try/catch` may have kept the earlier work. Inserted records have no Id until `commitWork()` runs, so use the relationship form of `registerNew` for children.
- **Unit of work list:** every object registered must be in the registry's `UOW` list, parents before children. Adding an object is fine, but reordering existing ones affects other features.
- **Empty results:** `Account a = [SELECT ...]` throws `QueryException` when nothing matches. A selector returns an empty list, so handle that case to give the same outcome.

Move code; don't rewrite it. Fix a bug only if the user asked. Otherwise leave it and report it. The exceptions are SOQL or DML in a loop and string-built SOQL that allows injection: fix those as you move the code, and mention them.

## 5. Tests

- Keep existing test assertions unchanged. They are the evidence that behavior was preserved. If one has to change, explain why.
- If the class has no useful tests, write data tests of its current behavior through the original public methods.
- Add mocked tests for new service logic that branches. Keep at least one unmocked test through the entry point, because mocks hide missing registrations.

## 6. Verify

1. Search for leftover SOQL and DML in the original class, and check that every new class has a `-meta.xml` and a registry entry in the registry the code actually calls.
2. Validate against the org with a dry run that includes every new and changed class and runs the relevant tests, including those of other classes that use a selector or registry you changed:
   `sf project deploy start --dry-run -m ApexClass:... --test-level RunSpecifiedTests --tests ...`
3. Fix failures you caused. If a failure looks unrelated, confirm it before calling it pre-existing.

Never do a real deploy unless the user asked for one.

## 7. Report

Keep it short:

- what moved where, with links to the files;
- the dry-run and test results, or a plain statement that nothing was compiled or run;
- any behavior differences, and bugs found but left alone;
- where the backup is, if you made one;
- the deploy command to run next.
