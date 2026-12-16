# Domain model gap: extracted against reference

reference: subjects/trainings/reference/trainings.domain (159 elements)
extracted: runs/20261116-01/3-domain/skill-only-cli/out (277 elements)

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 |   0.0% |   n/a |
| context | 4 | 5 | 4 | 100.0% |  80.0% |
| enum | 7 | 14 | 7 | 100.0% |  50.0% |
| event | 51 | 56 | 50 |  98.0% |  89.3% |
| interface | 0 | 22 | 0 |   n/a |   0.0% |
| invariant | 7 | 23 | 1 |  14.3% |   4.3% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 71 | 47 |  97.9% |  66.2% |
| module | 5 | 5 | 0 |   0.0% |   0.0% |
| reaction | 0 | 1 | 0 |   n/a |   0.0% |
| service | 1 | 5 | 0 |   0.0% |   0.0% |
| structure | 31 | 39 | 29 |  93.5% |  74.4% |
| subdomain | 0 | 8 | 0 |   n/a |   0.0% |
| **all** | 159 | 253 | 142 |  89.3% |  56.1% |

Among the pairs found: construct agrees 76/76; fields recall  76.2% precision  66.7%; enum members recall 100.0%; states recall 100.0%.

Names the model changed and kept the code's name beside: 0 (0 are names the reference knows); markers on a line declaring nothing: 0.

## In the reference, not extracted (17)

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
| service | FeuilleEmargement | Scheduling/ComplianceDocuments |  |
| event | EmargementOpened | Scheduling/ComplianceDocuments |  |
| module | Payments | Accounting |  |

## Extracted, not in the reference (111)

| construct | name | where | label |
|---|---|---|---|
| subdomain | PaymentTracking |  |  |
| subdomain | Bookkeeping |  |  |
| module | Accounting | Accounting |  |
| interface | AccountingApi | Accounting/Accounting |  |
| interface | PaymentPersistence | Accounting/Accounting |  |
| interface | PennylaneGateway | Accounting/Accounting |  |
| invariant | currencyKnown | Accounting/Accounting |  |
| service | PennylaneAdapter | Accounting/Accounting |  |
| query | ListPaymentsOfSession | Accounting/Accounting |  |
| query | ListPaymentsOfClient | Accounting/Accounting |  |
| subdomain | TrainingCatalog |  |  |
| module | Catalog | Catalog |  |
| interface | CatalogApi | Catalog/Catalog |  |
| interface | ProgramPersistence | Catalog/Catalog |  |
| invariant | choiceQuestionHasOptions | Catalog/Catalog |  |
| invariant | scaleQuestionHasItemsAndLevels | Catalog/Catalog |  |
| invariant | freeTextQuestionTakesNoChoices | Catalog/Catalog |  |
| value | Section | Catalog/Catalog |  |
| invariant | sectionHasQuestions | Catalog/Catalog |  |
| invariant | questionnaireHasSections | Catalog/Catalog |  |
| value | ProgramSummary | Catalog/Catalog |  |
| query | GetProgram | Catalog/Catalog |  |
| query | ListPrograms | Catalog/Catalog |  |
| subdomain | QualiopiCompliance |  |  |
| subdomain | DocumentRendering |  |  |
| subdomain | EmailDelivery |  |  |
| context | Compliance |  |  |
| module | Compliance | Compliance |  |
| interface | ComplianceApi | Compliance/Compliance |  |
| interface | ConventionPersistence | Compliance/Compliance |  |
| interface | AttestationPersistence | Compliance/Compliance |  |
| interface | SurveyPersistence | Compliance/Compliance |  |
| interface | BesoinsPersistence | Compliance/Compliance |  |
| interface | LearnerEvaluationPersistence | Compliance/Compliance |  |
| interface | RegistrePersistence | Compliance/Compliance |  |
| interface | EmailGateway | Compliance/Compliance |  |
| interface | DocumentRenderingGateway | Compliance/Compliance |  |
| enum | DocumentQualiopi | Compliance/Compliance |  |
| enum | EtatDocument | Compliance/Compliance |  |
| enum | ConventionState | Compliance/Compliance |  |
| enum | SurveyState | Compliance/Compliance |  |
| enum | TrainerRatingCriterion | Compliance/Compliance |  |
| enum | ContentRatingCriterion | Compliance/Compliance |  |
| enum | SessionState | Compliance/Compliance |  |
| value | GeneralFeedback | Compliance/Compliance |  |
| value | EntreeDocument | Compliance/Compliance |  |
| invariant | completedEntryHasCompletionDate | Compliance/Compliance |  |
| invariant | pendingEntryHasNoCompletionDate | Compliance/Compliance |  |
| invariant | receiveOnlyDocumentsAreNeverCompleted | Compliance/Compliance |  |
| invariant | trainerFilledDocumentIsNeverSent | Compliance/Compliance |  |
| service | ResendEmailSender | Compliance/Compliance |  |
| service | TypstDocumentRenderer | Compliance/Compliance |  |
| reaction | AutoIssueAttestationsOnCompletion | Compliance/Compliance |  |
| invariant | fullySignedHasBothSignatures | Compliance/Compliance |  |
| invariant | submittedSurveyIsComplete | Compliance/Compliance |  |
| entity | RegistreDocumentsQualiopi | Compliance/Compliance |  |
| query | GetConventionOfSession | Compliance/Compliance |  |
| query | GetRegistreOfSession | Compliance/Compliance |  |
| query | ListAttestationsOfSession | Compliance/Compliance |  |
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
| interface | LearnerPersistence | People/People |  |
| interface | TrainerPersistence | People/People |  |
| interface | ManagerPersistence | People/People |  |
| interface | AdminPersistence | People/People |  |
| value | EmailAddress | People/People |  |
| value | TrainerSignature | People/People |  |
| invariant | kindMatchesLength | People/People |  |
| invariant | sirenLength | People/People |  |
| service | LearnerImporter | People/People |  |
| query | ListClients | People/People |  |
| query | ListLearnersOfClient | People/People |  |
| query | ListTrainers | People/People |  |
| query | ListManagers | People/People |  |
| command | StoreTrainerSignature | People/People |  |
| command | RemoveTrainerSignature | People/People |  |
| command | ImportLearners | People/People |  |
| value | LearnerImportRow | People/People |  |
| event | TrainerSignatureStored | People/People |  |
| event | TrainerSignatureRemoved | People/People |  |
| subdomain | SessionDelivery |  |  |
| module | Scheduling | Scheduling |  |
| interface | SchedulingApi | Scheduling/Scheduling |  |
| interface | SessionPersistence | Scheduling/Scheduling |  |
| invariant | endDateNotBeforeStartDate | Scheduling/Scheduling |  |
| invariant | endTimeAfterStartTime | Scheduling/Scheduling |  |
| invariant | durationPositive | Scheduling/Scheduling |  |
| value | SessionSummary | Scheduling/Scheduling |  |
| value | SessionListItem | Scheduling/Scheduling |  |
| service | SessionLifecycleAdvisor | Scheduling/Scheduling |  |
| invariant | seatsPositive | Scheduling/Scheduling |  |
| invariant | cohortWithinCapacity | Scheduling/Scheduling |  |
| invariant | inPersonHasLocation | Scheduling/Scheduling |  |
| invariant | remoteHasMeetingUrl | Scheduling/Scheduling |  |
| invariant | plannedSessionHasNoCompletionDate | Scheduling/Scheduling |  |
| query | GetSession | Scheduling/Scheduling |  |
| query | ListSessions | Scheduling/Scheduling |  |
| query | ListUpcomingSessions | Scheduling/Scheduling |  |
| query | ListSessionsOfTrainer | Scheduling/Scheduling |  |
| query | ListSessionsOfClient | Scheduling/Scheduling |  |
| query | ListSessionsOfLearner | Scheduling/Scheduling |  |
| query | ListSessionsOfProgram | Scheduling/Scheduling |  |
| event | AttendanceSigned | Scheduling/Scheduling |  |
