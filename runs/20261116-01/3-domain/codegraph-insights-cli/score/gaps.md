# Domain model gap: extracted against reference

reference: subjects/trainings/reference/trainings.domain (159 elements)
extracted: runs/20261116-01/3-domain/codegraph-insights-cli/out (267 elements)

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 |   0.0% |   n/a |
| context | 4 | 4 | 4 | 100.0% | 100.0% |
| enum | 7 | 17 | 7 | 100.0% |  41.2% |
| event | 51 | 56 | 50 |  98.0% |  89.3% |
| interface | 0 | 21 | 0 |   n/a |   0.0% |
| invariant | 7 | 16 | 1 |  14.3% |   6.3% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 58 | 47 |  97.9% |  81.0% |
| module | 5 | 6 | 1 |  20.0% |  16.7% |
| reaction | 0 | 1 | 0 |   n/a |   0.0% |
| service | 1 | 6 | 1 | 100.0% |  16.7% |
| structure | 31 | 44 | 29 |  93.5% |  65.9% |
| subdomain | 0 | 8 | 0 |   n/a |   0.0% |
| **all** | 159 | 241 | 144 |  90.6% |  59.8% |

Among the pairs found: construct agrees 64/76; fields recall  92.1% precision  80.3%; enum members recall 100.0%; states recall 100.0%.

Names the model changed and kept the code's name beside: 0 (0 are names the reference knows); markers on a line declaring nothing: 0.

## In the reference, not extracted (15)

| construct | name | where | label |
|---|---|---|---|
| module | Programs | Catalog |  |
| value | QuestionnaireSection | Catalog/Programs |  |
| value | Answer | Catalog/Programs |  |
| module | Actors | People |  |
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

## Extracted, not in the reference (97)

| construct | name | where | label |
|---|---|---|---|
| subdomain | PaymentTracking |  |  |
| subdomain | BookkeepingPackage |  |  |
| module | Accounting | Accounting |  |
| interface | AccountingApi | Accounting/Accounting |  |
| interface | PaymentPersistence | Accounting/Accounting |  |
| interface | BookkeepingGateway | Accounting/Accounting |  |
| value | Ulid | Accounting/Accounting |  |
| service | PennylaneAdapter | Accounting/Accounting |  |
| subdomain | TrainingCatalog |  |  |
| module | Catalog | Catalog |  |
| interface | CatalogApi | Catalog/Catalog |  |
| interface | ProgramPersistence | Catalog/Catalog |  |
| value | Slug | Catalog/Catalog |  |
| invariant | choiceQuestionsOfferOptions | Catalog/Catalog |  |
| invariant | scaleQuestionsRateItems | Catalog/Catalog |  |
| invariant | freeTextTakesNoChoices | Catalog/Catalog |  |
| value | Section | Catalog/Catalog |  |
| invariant | sectionHasQuestions | Catalog/Catalog |  |
| invariant | questionnaireHasSections | Catalog/Catalog |  |
| value | ProgramSummary | Catalog/Catalog |  |
| query | ListPrograms | Catalog/Catalog |  |
| query | SearchPrograms | Catalog/Catalog |  |
| subdomain | PeopleDirectory |  |  |
| module | People | People |  |
| interface | PeopleApi | People/People |  |
| interface | ClientPersistence | People/People |  |
| interface | TrainerPersistence | People/People |  |
| interface | ManagerPersistence | People/People |  |
| interface | LearnerPersistence | People/People |  |
| interface | AdminPersistence | People/People |  |
| value | EmailAddress | People/People |  |
| invariant | kindFollowsLength | People/People |  |
| value | TrainerSignature | People/People |  |
| value | LearnerImportRow | People/People |  |
| service | LearnerImportService | People/People |  |
| invariant | usernameFormat | People/People |  |
| command | StoreTrainerSignature | People/People |  |
| command | RemoveTrainerSignature | People/People |  |
| command | ImportLearners | People/People |  |
| event | TrainerSignatureStored | People/People |  |
| event | TrainerSignatureRemoved | People/People |  |
| subdomain | SessionDelivery |  |  |
| subdomain | QualiopiCompliance |  |  |
| subdomain | EmailDelivery |  |  |
| subdomain | DocumentRendering |  |  |
| module | SharedTypes | Scheduling |  |
| module | Integrations | Scheduling |  |
| interface | EmailSending | Scheduling/Integrations |  |
| interface | DocumentRendering | Scheduling/Integrations |  |
| value | RenderedDocument | Scheduling/Integrations |  |
| service | ResendEmailAdapter | Scheduling/Integrations |  |
| service | TypstRenderingAdapter | Scheduling/Integrations |  |
| interface | SessionApi | Scheduling/Sessions |  |
| interface | SessionPersistence | Scheduling/Sessions |  |
| interface | ConventionPersistence | Scheduling/Sessions |  |
| interface | AttestationPersistence | Scheduling/Sessions |  |
| interface | SurveyPersistence | Scheduling/Sessions |  |
| interface | LearnerEvaluationPersistence | Scheduling/Sessions |  |
| interface | NeedsEvaluationPersistence | Scheduling/Sessions |  |
| interface | RegistryPersistence | Scheduling/Sessions |  |
| enum | SessionState | Scheduling/Sessions |  |
| enum | ConventionState | Scheduling/Sessions |  |
| enum | DocumentQualiopi | Scheduling/Sessions |  |
| enum | DocumentState | Scheduling/Sessions |  |
| enum | FormState | Scheduling/Sessions |  |
| enum | LifecyclePhase | Scheduling/Sessions |  |
| enum | StepState | Scheduling/Sessions |  |
| enum | StepKey | Scheduling/Sessions |  |
| invariant | datesInOrder | Scheduling/Sessions |  |
| invariant | timesInOrder | Scheduling/Sessions |  |
| invariant | durationPositive | Scheduling/Sessions |  |
| value | SessionSummary | Scheduling/Sessions |  |
| value | SessionListItem | Scheduling/Sessions |  |
| value | LifecycleStep | Scheduling/Sessions |  |
| value | SessionLifecycle | Scheduling/Sessions |  |
| value | GeneralFeedback | Scheduling/Sessions |  |
| service | TrainerAvailability | Scheduling/Sessions |  |
| reaction | IssueAttestationsOnSessionCompleted | Scheduling/Sessions |  |
| invariant | seatsRespected | Scheduling/Sessions |  |
| invariant | completedHasTrainer | Scheduling/Sessions |  |
| invariant | inPersonHasLocation | Scheduling/Sessions |  |
| invariant | remoteHasMeetingUrl | Scheduling/Sessions |  |
| enum | TrainerRatingCriterion | Scheduling/Sessions |  |
| enum | ContentRatingCriterion | Scheduling/Sessions |  |
| value | EntreeDocument | Scheduling/Sessions |  |
| invariant | fullySignedWhenBothSigned | Scheduling/Sessions |  |
| aggregate | RegistreDocumentsQualiopi | Scheduling/Sessions |  |
| query | ListSessions | Scheduling/Sessions |  |
| query | ListUpcomingSessions | Scheduling/Sessions |  |
| query | GetSessionLifecycle | Scheduling/Sessions |  |
| command | CreateSurveysForSession | Scheduling/Sessions |  |
| command | SendConvocations | Scheduling/Sessions |  |
| command | SendCertificats | Scheduling/Sessions |  |
| event | AttendanceSigned | Scheduling/Sessions |  |
| event | SurveyCreated | Scheduling/Sessions |  |
| event | ConvocationsSent | Scheduling/Sessions |  |
| event | CertificatsSent | Scheduling/Sessions |  |

## Found under another construct (12)

| construct | name | where | label |
|---|---|---|---|
| entity → aggregate | Program | Catalog/Programs |  |
| entity → aggregate | Client | People/Actors |  |
| entity → aggregate | Trainer | People/Actors |  |
| entity → aggregate | Manager | People/Actors |  |
| entity → aggregate | Learner | People/Actors |  |
| entity → aggregate | Admin | People/Actors |  |
| entity → aggregate | ConventionDeFormation | Scheduling/ComplianceDocuments |  |
| entity → aggregate | AttestationDeFormation | Scheduling/ComplianceDocuments |  |
| entity → aggregate | SatisfactionSurvey | Scheduling/ComplianceDocuments |  |
| entity → aggregate | LearnerEvaluation | Scheduling/ComplianceDocuments |  |
| entity → aggregate | EvaluationDesBesoins | Scheduling/ComplianceDocuments |  |
| entity → aggregate | PaymentRecord | Accounting/Payments |  |
