# fflib layers

Contents: Registration · Selector · Service · Domain · Unit of work · LWC controller

The flow is controller or handler → service → selector and domain → unit of work. The examples build a small "open cases" feature. They haven't been compiled as a set, so validate your version against the org.

## Registration

Classes are created through factories on an application class, which is what lets tests replace them with mocks. A class missing from the map fails at runtime, not at compile time, and mocked tests don't reveal it.

```apex
// In Application.service
OpenCases_Service_Interface.class => OpenCases_Service_Impl.class
// In Application.selector (needed by Application.domain too)
Case.SObjectType => Case_Selector.class
// In Application.domain
Case.SObjectType => Cases.Constructor.class
```

- Use `Application` unless the feature already has its own registry (`CaseNotificationApplication`, `Service_Desk_Application` and so on). Resolve and mock through the same registry you registered in. `HaloStatsController` resolves through `Application` while its classes are registered in `HaloStatsApplication`.
- Any object written through `Application.UOW` must be in its list. The order is insert order, so put parents before children.

## Selector

All queries for an object live in its selector.

```apex
public inherited sharing class Case_Selector extends fflib_SObjectSelector {
    public Case_Selector() {
        super(false, true, true); // field sets off, object access on, field access on
    }

    public Schema.SObjectType getSObjectType() {
        return Case.SObjectType;
    }

    // Fields every query returns
    public List<Schema.SObjectField> getSObjectFieldList() {
        return new List<Schema.SObjectField>{ Case.Id, Case.CaseNumber, Case.Subject, Case.Status };
    }

    public List<Case> selectOpenByAccountId(Set<Id> accountIds) {
        return (List<Case>) Database.query(
            newQueryFactory()
                .selectField(Case.AccountId)
                .setCondition('AccountId IN :accountIds AND IsClosed = false')
                .setOrdering(Case.CreatedDate, fflib_QueryFactory.SortOrder.DESCENDING)
                .setLimit(200)
                .toSOQL()
        );
    }
}
```

- `Case_Selector` already exists: add methods to it. Name them `selectBy…` / `select…`, take sets, and return lists.
- Add fields only one query needs with `selectField`. Growing the base list affects every caller, and with field access enforced it can break users who lack the new field.
- A bind variable must be a local variable or parameter of the method that calls `Database.query`.

## Service

The full form has three parts. The static facade is what callers use.

```apex
public interface OpenCases_Service_Interface {
    void closeCases(Set<Id> caseIds);
}

public with sharing class OpenCases_Service {
    public static void closeCases(Set<Id> caseIds) {
        service().closeCases(caseIds);
    }

    private static OpenCases_Service_Interface service() {
        return (OpenCases_Service_Interface) Application.service.newInstance(OpenCases_Service_Interface.class);
    }
}

public with sharing class OpenCases_Service_Impl implements OpenCases_Service_Interface {
    public void closeCases(Set<Id> caseIds) {
        Case_Selector selector = (Case_Selector) Application.selector.newInstance(Case.SObjectType);
        fflib_ISObjectUnitOfWork unitOfWork = Application.UOW.newInstance();
        for (Case record : selector.selectById(caseIds)) {
            unitOfWork.registerDirty(new Case(Id = record.Id, Status = 'Closed'));
        }
        unitOfWork.commitWork();
    }
}
```

Each type goes in its own file. If one implementation is all that's likely, register the class against itself (`AccountGeoService.class => AccountGeoService.class`) and skip the interface.

Services take Ids or records and know nothing about LWCs or `Trigger` variables, so that triggers, batches and controllers can all call them.

## Domain

A domain class holds rules about a set of records of one object. It needs the inner `Constructor` class for the factory:

```apex
public inherited sharing class Cases extends fflib_SObjectDomain {
    public Cases(List<Case> records) {
        super(records);
    }

    public class Constructor implements fflib_SObjectDomain.IConstructable {
        public fflib_SObjectDomain construct(List<SObject> records) {
            return new Cases(records);
        }
    }
}
```

Extend `DomainObject` instead when the rules apply only to certain record types; see `Accounts`. Domain classes can also handle triggers, but don't combine that with a `TriggerHandler` on the same object.

## Unit of work

- Use `registerNew`, `registerDirty`, `registerDeleted` and, for a child of a not-yet-inserted parent, `registerNew(child, Contact.AccountId, parentAccount)`. Call `commitWork()` once, at the end.
- `commitWork()` rolls everything back and rethrows on failure, so don't wrap it in a try/catch that only rethrows.
- For a single DML statement on one object, plain `update as user records;` is fine and does check field access.

## LWC controller

Controllers call the service, translate errors, and nothing else.

```apex
public with sharing class OpenCases_Controller {
    @AuraEnabled(cacheable=true)
    public static List<Case> getOpenCases(Id accountId) {
        Case_Selector selector = (Case_Selector) Application.selector.newInstance(Case.SObjectType);
        return selector.selectOpenByAccountId(new Set<Id>{ accountId });
    }

    @AuraEnabled
    public static void closeCases(List<Id> caseIds) {
        try {
            OpenCases_Service.closeCases(new Set<Id>(caseIds));
        } catch (Exception e) {
            Logger.error('Closing cases failed', e);
            Logger.saveLog();
            throw buildException('The cases could not be closed.');
        }
    }

    // Without setMessage, Apex tests see "Script-thrown exception" instead of the message
    private static AuraHandledException buildException(String message) {
        AuraHandledException ex = new AuraHandledException(message);
        ex.setMessage(message);
        return ex;
    }
}
```

- `cacheable=true` is for reads. It is required for `@wire` and forbids DML.
- Pass on messages written for users, such as validation errors from your own exception type. Replace unexpected ones with a general message and log the detail.
- Return records or a small wrapper with `@AuraEnabled` properties. Return only the fields the component shows.
- Validate on the server too. Anyone with access to the class can call its methods with any arguments.
