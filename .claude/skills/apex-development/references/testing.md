# Apex tests

Test behavior with real data where the database matters (triggers, selectors, rollups), and use mocks for service logic with many branches. Name the class `<Class>_Test` and each method for what it proves: `movingOpportunityUpdatesBothAccounts`.

## Data tests

Follow `OpportunityTriggerHandler_Test`:

- `@testSetup` for shared records, and small private builders (`buildOpp(accountId, amount)`) for the rest.
- `insert as system` in setup, so the result doesn't depend on the running user's access. Use `System.runAs` when access is what you're testing.
- `Assert.areEqual(expected, actual, 'why it should be so')`, with one action between `Test.startTest()` and `Test.stopTest()`.
- Cover, where they apply: 200 records, null or missing lookups, a change that should do nothing, moving a record between parents, delete and undelete.
- Never use `SeeAllData=true` or hard-coded Ids.

The org has validation rules and automation that aren't in this repo. If an insert fails in a test, read the error and check the org before changing the code. The org is multi-currency, so set `CurrencyIsoCode` when asserting amounts.

## Mocked tests

Mocks go into the same factory the code uses:

```apex
@isTest
static void closesSelectedCases() {
    Id caseId = fflib_IDGenerator.generate(Case.SObjectType);
    fflib_ApexMocks mocks = new fflib_ApexMocks();
    Case_Selector selector = (Case_Selector) mocks.mock(Case_Selector.class);
    fflib_SObjectUnitOfWork unitOfWork = (fflib_SObjectUnitOfWork) mocks.mock(fflib_SObjectUnitOfWork.class);

    mocks.startStubbing();
    mocks.when(selector.sObjectType()).thenReturn(Case.SObjectType); // setMock needs this
    mocks.when(selector.selectById(new Set<Id>{ caseId })).thenReturn(new List<Case>{ new Case(Id = caseId) });
    mocks.stopStubbing();

    Application.selector.setMock(selector);
    Application.UOW.setMock(unitOfWork);

    Test.startTest();
    OpenCases_Service.closeCases(new Set<Id>{ caseId });
    Test.stopTest();

    ((fflib_SObjectUnitOfWork) mocks.verify(unitOfWork, 1)).registerDirty(new Case(Id = caseId, Status = 'Closed'));
    ((fflib_SObjectUnitOfWork) mocks.verify(unitOfWork, 1)).commitWork();
}
```

- Call `stopStubbing()` before `setMock`.
- Mock a service with `Application.service.setMock(OpenCases_Service_Interface.class, mockService)`.
- A mocked domain also needs `sObjectType()` stubbed.
- To simulate a failure in a void method: `((fflib_SObjectUnitOfWork) mocks.doThrowWhen(new DmlException(), unitOfWork)).commitWork();`
- Some existing tests use `UniversalMocker` with constructor injection (`Case_Service_Test`). Keep to the library a test class already uses.
- Mocked tests never touch the real registration, so also include at least one test that runs the feature without mocks.

## Expected exceptions

Many existing tests put the only assertion inside `catch`, so they pass even when nothing is thrown. Fail explicitly:

```apex
try {
    OpenCases_Controller.closeCases(caseIds);
    Assert.fail('Expected an AuraHandledException');
} catch (AuraHandledException e) {
    Assert.areEqual('The cases could not be closed.', e.getMessage());
}
```

## Callouts

Use `Test.setMock(HttpCalloutMock.class, new MyMock(200))` with an inner mock class that takes the status code, as in `HaloStatsServiceTest`. Cover success and at least one error status.
