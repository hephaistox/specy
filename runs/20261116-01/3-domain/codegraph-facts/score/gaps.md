# Domain model gap: extracted against reference

reference: subjects/trainings/reference/trainings.domain (159 elements)
extracted: runs/20261116-01/3-domain/codegraph-facts/out (270 elements)

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 |   0.0% |   n/a |
| context | 4 | 5 | 4 | 100.0% |  80.0% |
| enum | 7 | 15 | 7 | 100.0% |  46.7% |
| event | 51 | 55 | 49 |  96.1% |  89.1% |
| interface | 0 | 21 | 0 |   n/a |   0.0% |
| invariant | 7 | 23 | 1 |  14.3% |   4.3% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 55 | 47 |  97.9% |  85.5% |
| module | 5 | 5 | 0 |   0.0% |   0.0% |
| reaction | 0 | 1 | 0 |   n/a |   0.0% |
| service | 1 | 11 | 0 |   0.0% |   0.0% |
| structure | 31 | 39 | 29 |  93.5% |  74.4% |
| subdomain | 0 | 9 | 0 |   n/a |   0.0% |
| **all** | 159 | 243 | 141 |  88.7% |  58.0% |

Among the pairs found: construct agrees 74/76; fields recall  92.6% precision  80.4%; enum members recall 100.0%; states recall 100.0%.

Names the model changed and kept the code's name beside: 0 (0 are names the reference knows); markers on a line declaring nothing: 0.

## In the reference, not extracted (18)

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
| event | SigningInvitationsSent | Scheduling/ComplianceDocuments |  |
| module | Payments | Accounting |  |

## Extracted, not in the reference (102)

| construct | name | where | label |
|---|---|---|---|
| subdomain | PaymentTracking |  |  |
| subdomain | Bookkeeping |  |  |
| module | Accounting | Accounting |  |
| interface | AccountingApi | Accounting/Accounting |  |
| interface | PaymentPersistence | Accounting/Accounting |  |
| interface | BookkeepingGateway | Accounting/Accounting |  |
| invariant | linkedReferenceNotBlank | Accounting/Accounting |  |
| service | PennylaneClient | Accounting/Accounting |  |
| subdomain | TrainingCatalog |  |  |
| module | Catalog | Catalog |  |
| interface | CatalogApi | Catalog/Catalog |  |
| interface | ProgramPersistence | Catalog/Catalog |  |
| value | Slug | Catalog/Catalog |  |
| invariant | choiceQuestionsHaveOptions | Catalog/Catalog |  |
| invariant | scaleQuestionsHaveItemsAndLevels | Catalog/Catalog |  |
| invariant | freeTextTakesNoChoices | Catalog/Catalog |  |
| value | Section | Catalog/Catalog |  |
| invariant | sectionHasQuestions | Catalog/Catalog |  |
| invariant | questionnaireHasSections | Catalog/Catalog |  |
| value | ProgramSummary | Catalog/Catalog |  |
| subdomain | QualityCompliance |  |  |
| subdomain | DocumentRendering |  |  |
| context | Compliance |  |  |
| module | Compliance | Compliance |  |
| interface | ComplianceApi | Compliance/Compliance |  |
| interface | CompliancePersistence | Compliance/Compliance |  |
| interface | ComplianceMailer | Compliance/Compliance |  |
| interface | DocumentRendering | Compliance/Compliance |  |
| enum | ConventionState | Compliance/Compliance |  |
| enum | SurveyState | Compliance/Compliance |  |
| enum | EtatEvaluationBesoins | Compliance/Compliance |  |
| enum | EtatDocument | Compliance/Compliance |  |
| enum | QualiopiDocument | Compliance/Compliance |  |
| enum | TrainerRatingCriterion | Compliance/Compliance |  |
| enum | ContentRatingCriterion | Compliance/Compliance |  |
| enum | SessionState | Compliance/Compliance |  |
| value | GeneralFeedback | Compliance/Compliance |  |
| value | EntreeDocument | Compliance/Compliance |  |
| invariant | sentEntryHasSendMoment | Compliance/Compliance |  |
| invariant | completeEntryHasCompletionMoment | Compliance/Compliance |  |
| service | AttendanceHours | Compliance/Compliance |  |
| service | DocumentDispatch | Compliance/Compliance |  |
| reaction | AutoIssueAttestationsOnCompletion | Compliance/Compliance |  |
| entity | RegistreDocumentsQualiopi | Compliance/Compliance |  |
| service | ComplianceStore | Compliance/Compliance |  |
| service | EmailSender | Compliance/Compliance |  |
| service | DocumentRenderer | Compliance/Compliance |  |
| command | CreateSurveysForSession | Compliance/Compliance |  |
| command | SendConvocations | Compliance/Compliance |  |
| command | SendCertificats | Compliance/Compliance |  |
| event | SurveyCreated | Compliance/Compliance |  |
| event | ConvocationsSent | Compliance/Compliance |  |
| event | CertificatsSent | Compliance/Compliance |  |
| subdomain | PeopleDirectory |  |  |
| subdomain | BackOfficeAccess |  |  |
| module | People | People |  |
| interface | PeopleApi | People/People |  |
| interface | ClientPersistence | People/People |  |
| interface | LearnerPersistence | People/People |  |
| interface | TrainerPersistence | People/People |  |
| interface | ManagerPersistence | People/People |  |
| interface | AdminPersistence | People/People |  |
| interface | PasswordHashing | People/People |  |
| value | EmailAddress | People/People |  |
| invariant | kindMatchesLength | People/People |  |
| invariant | sirenLength | People/People |  |
| service | LearnerImport | People/People |  |
| invariant | matriculeLength | People/People |  |
| invariant | passwordHashNotBlank | People/People |  |
| service | PasswordHasher | People/People |  |
| command | StoreTrainerSignature | People/People |  |
| command | RemoveTrainerSignature | People/People |  |
| command | ImportLearners | People/People |  |
| event | TrainerSignatureStored | People/People |  |
| event | TrainerSignatureRemoved | People/People |  |
| subdomain | SessionDelivery |  |  |
| subdomain | TransactionalEmail |  |  |
| module | Scheduling | Scheduling |  |
| interface | SchedulingApi | Scheduling/Scheduling |  |
| interface | SessionPersistence | Scheduling/Scheduling |  |
| interface | EmargementLinks | Scheduling/Scheduling |  |
| interface | SigningTokens | Scheduling/Scheduling |  |
| interface | SchedulingMailer | Scheduling/Scheduling |  |
| invariant | endNotBeforeStart | Scheduling/Scheduling |  |
| invariant | endTimeAfterStartTime | Scheduling/Scheduling |  |
| invariant | positiveDuration | Scheduling/Scheduling |  |
| value | SessionSummary | Scheduling/Scheduling |  |
| value | SessionListItem | Scheduling/Scheduling |  |
| value | EmargementLink | Scheduling/Scheduling |  |
| service | EmargementService | Scheduling/Scheduling |  |
| invariant | CompletedSessionKeepsATrainer | Scheduling/Scheduling |  |
| invariant | seatsAtLeastOne | Scheduling/Scheduling |  |
| invariant | cohortWithinCapacity | Scheduling/Scheduling |  |
| invariant | inPersonHasLocation | Scheduling/Scheduling |  |
| invariant | remoteHasMeetingUrl | Scheduling/Scheduling |  |
| invariant | completionTimestampMatchesState | Scheduling/Scheduling |  |
| invariant | imageOnlyForHandSignature | Scheduling/Scheduling |  |
| service | EmargementLinkStore | Scheduling/Scheduling |  |
| service | TokenHasher | Scheduling/Scheduling |  |
| query | ListSessions | Scheduling/Scheduling |  |
| query | FindUpcomingSessions | Scheduling/Scheduling |  |
| event | AttendanceSigned | Scheduling/Scheduling |  |

## Found under another construct (2)

| construct | name | where | label |
|---|---|---|---|
| entity → aggregate | Program | Catalog/Programs |  |
| entity → value | Enrollment | Scheduling/Sessions |  |
