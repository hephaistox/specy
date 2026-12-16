# Domain model gap: extracted against reference

reference: subjects/trainings/reference/trainings.domain (159 elements)
extracted: runs/20261116-01/3-domain/skill-only/out (270 elements)

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 |   0.0% |   n/a |
| context | 4 | 5 | 4 | 100.0% |  80.0% |
| enum | 7 | 13 | 7 | 100.0% |  53.8% |
| event | 51 | 56 | 50 |  98.0% |  89.3% |
| interface | 0 | 25 | 0 |   n/a |   0.0% |
| invariant | 7 | 18 | 1 |  14.3% |   5.6% |
| machine | 4 | 5 | 4 | 100.0% |  80.0% |
| message | 48 | 57 | 47 |  97.9% |  82.5% |
| module | 5 | 5 | 0 |   0.0% |   0.0% |
| reaction | 0 | 1 | 0 |   n/a |   0.0% |
| service | 1 | 9 | 1 | 100.0% |  11.1% |
| structure | 31 | 39 | 29 |  93.5% |  74.4% |
| subdomain | 0 | 6 | 0 |   n/a |   0.0% |
| **all** | 159 | 239 | 143 |  89.9% |  59.8% |

Among the pairs found: construct agrees 76/76; fields recall  91.6% precision  80.0%; enum members recall 100.0%; states recall 100.0%.

Names the model changed and kept the code's name beside: 0 (0 are names the reference knows); markers on a line declaring nothing: 0.

## In the reference, not extracted (16)

| construct | name | where | label |
|---|---|---|---|
| module | Programs | Catalog |  |
| value | QuestionnaireSection | Catalog/Programs |  |
| value | Answer | Catalog/Programs |  |
| module | Actors | People |  |
| module | Sessions | Scheduling |  |
| invariant | hasAtLeastOneTrainer | Scheduling/Sessions |  |
| invariant | capacityRespected | Scheduling/Sessions |  |
| invariant | cohortFrozen | Scheduling/Sessions |  |
| invariant | validSchedule | Scheduling/Sessions |  |
| invariant | enrollmentWithinCapacity | Scheduling/Sessions |  |
| agreement | TrainerNoOverlap | Scheduling/Sessions |  |
| query | compensation | Scheduling/Sessions |  |
| module | ComplianceDocuments | Scheduling |  |
| invariant | submittedCarriesAnswers | Scheduling/ComplianceDocuments |  |
| event | EmargementOpened | Scheduling/ComplianceDocuments |  |
| module | Payments | Accounting |  |

## Extracted, not in the reference (96)

| construct | name | where | label |
|---|---|---|---|
| subdomain | PaymentTracking |  |  |
| subdomain | Bookkeeping |  |  |
| module | Accounting | Accounting |  |
| interface | AccountingApi | Accounting/Accounting |  |
| interface | PaymentPersistence | Accounting/Accounting |  |
| interface | AccountingLedger | Accounting/Accounting |  |
| enum | SessionState | Accounting/Accounting |  |
| value | Ulid | Accounting/Accounting |  |
| service | PennylaneClient | Accounting/Accounting |  |
| machine | ReconciliationLifecycle | Accounting/Accounting |  |
| query | PaymentsOfSession | Accounting/Accounting |  |
| query | PaymentsOfClient | Accounting/Accounting |  |
| subdomain | TrainingCatalog |  |  |
| module | Catalog | Catalog |  |
| interface | CatalogApi | Catalog/Catalog |  |
| interface | ProgramPersistence | Catalog/Catalog |  |
| value | Slug | Catalog/Catalog |  |
| value | ProgramSummary | Catalog/Catalog |  |
| invariant | choiceQuestionsOfferOptions | Catalog/Catalog |  |
| invariant | scaleQuestionsRateItems | Catalog/Catalog |  |
| invariant | freeTextTakesNoChoices | Catalog/Catalog |  |
| value | Section | Catalog/Catalog |  |
| invariant | sectionHasQuestions | Catalog/Catalog |  |
| invariant | questionnaireHasSections | Catalog/Catalog |  |
| query | ListPrograms | Catalog/Catalog |  |
| query | SearchPrograms | Catalog/Catalog |  |
| subdomain | QualiopiCompliance |  |  |
| context | Compliance |  |  |
| module | Compliance | Compliance |  |
| interface | ComplianceApi | Compliance/Compliance |  |
| interface | ConventionPersistence | Compliance/Compliance |  |
| interface | AttestationPersistence | Compliance/Compliance |  |
| interface | SurveyPersistence | Compliance/Compliance |  |
| interface | LearnerEvaluationPersistence | Compliance/Compliance |  |
| interface | NeedsEvaluationPersistence | Compliance/Compliance |  |
| interface | RegistrePersistence | Compliance/Compliance |  |
| interface | DocumentRendering | Compliance/Compliance |  |
| interface | ComplianceMailing | Compliance/Compliance |  |
| enum | DocumentQualiopi | Compliance/Compliance |  |
| enum | EtatDocument | Compliance/Compliance |  |
| enum | ConventionState | Compliance/Compliance |  |
| enum | SurveyState | Compliance/Compliance |  |
| enum | EtatEvaluationBesoins | Compliance/Compliance |  |
| value | GeneralFeedback | Compliance/Compliance |  |
| value | EntreeDocument | Compliance/Compliance |  |
| service | DocumentRenderer | Compliance/Compliance |  |
| service | EmailSender | Compliance/Compliance |  |
| service | AttendanceHours | Compliance/Compliance |  |
| service | QualiopiDispatch | Compliance/Compliance |  |
| reaction | AutoIssueAttestationsOnCompletion | Compliance/Compliance |  |
| invariant | stateFollowsSignatures | Compliance/Compliance |  |
| invariant | submittedHasFeedback | Compliance/Compliance |  |
| entity | RegistreDocumentsQualiopi | Compliance/Compliance |  |
| command | CreateSurveysForSession | Compliance/Compliance |  |
| command | SendConvocations | Compliance/Compliance |  |
| command | SendCertificats | Compliance/Compliance |  |
| event | SurveyCreated | Compliance/Compliance |  |
| event | ConvocationsSent | Compliance/Compliance |  |
| event | CertificatsSent | Compliance/Compliance |  |
| subdomain | PeopleDirectory |  |  |
| module | People | People |  |
| interface | PeopleApi | People/People |  |
| interface | ClientPersistence | People/People |  |
| interface | TrainerPersistence | People/People |  |
| interface | ManagerPersistence | People/People |  |
| interface | LearnerPersistence | People/People |  |
| interface | AdminPersistence | People/People |  |
| interface | PasswordHashing | People/People |  |
| value | EmailAddress | People/People |  |
| invariant | kindFollowsLength | People/People |  |
| value | TrainerSignature | People/People |  |
| value | LearnerImportRow | People/People |  |
| service | PasswordHasher | People/People |  |
| service | LearnerImportService | People/People |  |
| command | StoreTrainerSignature | People/People |  |
| command | RemoveTrainerSignature | People/People |  |
| command | ImportLearners | People/People |  |
| event | TrainerSignatureStored | People/People |  |
| event | TrainerSignatureRemoved | People/People |  |
| subdomain | SessionDelivery |  |  |
| module | Scheduling | Scheduling |  |
| interface | SchedulingApi | Scheduling/Scheduling |  |
| interface | SessionPersistence | Scheduling/Scheduling |  |
| interface | EmargementLinks | Scheduling/Scheduling |  |
| interface | EmailDelivery | Scheduling/Scheduling |  |
| invariant | datesInOrder | Scheduling/Scheduling |  |
| invariant | timesInOrder | Scheduling/Scheduling |  |
| invariant | durationPositive | Scheduling/Scheduling |  |
| service | EmargementLinkStore | Scheduling/Scheduling |  |
| invariant | onlyHandSignatureCarriesImage | Scheduling/Scheduling |  |
| invariant | seatsPositive | Scheduling/Scheduling |  |
| invariant | cohortWithinCapacity | Scheduling/Scheduling |  |
| invariant | inPersonHasLocation | Scheduling/Scheduling |  |
| invariant | remoteHasMeetingUrl | Scheduling/Scheduling |  |
| invariant | doneSessionHasTrainer | Scheduling/Scheduling |  |
| event | AttendanceSigned | Scheduling/Scheduling |  |
