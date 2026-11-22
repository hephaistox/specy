# Domain model gap: extracted against reference

reference: /home/jeremie/specy-eval/subjects/trainings/reference/trainings.domain (159 elements)
extracted: /home/jeremie/specy-eval/runs/20261116-02/3-domain/codegraph-insights-cli/out (268 elements)

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 |   0.0% |   n/a |
| context | 4 | 5 | 4 | 100.0% |  80.0% |
| enum | 7 | 15 | 7 | 100.0% |  46.7% |
| event | 51 | 55 | 49 |  96.1% |  89.1% |
| interface | 0 | 22 | 0 |   n/a |   0.0% |
| invariant | 7 | 22 | 1 |  14.3% |   4.5% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 55 | 45 |  93.8% |  81.8% |
| module | 5 | 5 | 0 |   0.0% |   0.0% |
| reaction | 0 | 1 | 0 |   n/a |   0.0% |
| service | 1 | 4 | 0 |   0.0% |   0.0% |
| structure | 31 | 41 | 29 |  93.5% |  70.7% |
| subdomain | 0 | 8 | 0 |   n/a |   0.0% |
| **all** | 159 | 237 | 139 |  87.4% |  58.6% |

Among the pairs found: construct agrees 74/74; fields recall  92.9% precision  80.5%; enum members recall 100.0%; states recall 100.0%.

Names the model changed and kept the code's name beside: 0 (0 are names the reference knows); markers on a line declaring nothing: 0.

## In the reference, not extracted (20)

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
| command | OpenEmargement | Scheduling/ComplianceDocuments |  |
| command | InviteLearnersToSign | Scheduling/ComplianceDocuments |  |
| event | EmargementOpened | Scheduling/ComplianceDocuments |  |
| event | SigningInvitationsSent | Scheduling/ComplianceDocuments |  |
| module | Payments | Accounting |  |

## Extracted, not in the reference (98)

| construct | name | where | label |
|---|---|---|---|
| subdomain | PaymentTracking |  |  |
| subdomain | Bookkeeping |  |  |
| module | Accounting | Accounting |  |
| interface | AccountingApi | Accounting/Accounting |  |
| interface | PennylaneClient | Accounting/Accounting |  |
| interface | PaymentPersistence | Accounting/Accounting |  |
| value | Ulid | Accounting/Accounting |  |
| invariant | amountHasCentsPrecision | Accounting/Accounting |  |
| service | PennylaneClientStub | Accounting/Accounting |  |
| subdomain | TrainingCatalog |  |  |
| module | Catalog | Catalog |  |
| interface | CatalogApi | Catalog/Catalog |  |
| interface | ProgramPersistence | Catalog/Catalog |  |
| value | Slug | Catalog/Catalog |  |
| invariant | choiceQuestionsTakeOptions | Catalog/Catalog |  |
| invariant | scaleQuestionsTakeItemsAndLevels | Catalog/Catalog |  |
| invariant | freeTextQuestionsTakeNothing | Catalog/Catalog |  |
| value | Section | Catalog/Catalog |  |
| invariant | sectionHasQuestions | Catalog/Catalog |  |
| invariant | questionnaireHasSections | Catalog/Catalog |  |
| query | ListPrograms | Catalog/Catalog |  |
| query | SearchPrograms | Catalog/Catalog |  |
| value | ProgramSummary | Catalog/Catalog |  |
| subdomain | QualiopiCompliance |  |  |
| subdomain | DocumentRendering |  |  |
| subdomain | TransactionalEmail |  |  |
| context | Compliance |  |  |
| module | Compliance | Compliance |  |
| interface | ComplianceApi | Compliance/Compliance |  |
| interface | EmailSender | Compliance/Compliance |  |
| interface | DocumentRenderer | Compliance/Compliance |  |
| interface | ConventionPersistence | Compliance/Compliance |  |
| interface | AttestationPersistence | Compliance/Compliance |  |
| interface | SurveyPersistence | Compliance/Compliance |  |
| interface | LearnerEvaluationPersistence | Compliance/Compliance |  |
| interface | EvaluationDesBesoinsPersistence | Compliance/Compliance |  |
| interface | RegistrePersistence | Compliance/Compliance |  |
| enum | ConventionState | Compliance/Compliance |  |
| enum | SurveyState | Compliance/Compliance |  |
| enum | EtatEvaluationBesoins | Compliance/Compliance |  |
| enum | EtatDocument | Compliance/Compliance |  |
| enum | DocumentQualiopi | Compliance/Compliance |  |
| enum | TrainerRatingCriterion | Compliance/Compliance |  |
| enum | ContentRatingCriterion | Compliance/Compliance |  |
| value | GeneralFeedback | Compliance/Compliance |  |
| value | EntreeDocument | Compliance/Compliance |  |
| service | ResendEmailSender | Compliance/Compliance |  |
| service | TypstDocumentRenderer | Compliance/Compliance |  |
| reaction | IssueAttestationsOnSessionCompleted | Compliance/Compliance |  |
| invariant | fullySignedMeansBothSigned | Compliance/Compliance |  |
| invariant | submittedHasDate | Compliance/Compliance |  |
| invariant | evaluationHasScores | Compliance/Compliance |  |
| entity | RegistreDocumentsQualiopi | Compliance/Compliance |  |
| command | CreateSurvey | Compliance/Compliance |  |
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
| invariant | kindMatchesLength | People/People |  |
| invariant | signatureImageNotTooLarge | People/People |  |
| value | TrainerSignature | People/People |  |
| invariant | titleNotBlank | People/People |  |
| invariant | usernameFormat | People/People |  |
| invariant | passwordHashNotBlank | People/People |  |
| command | StoreTrainerSignature | People/People |  |
| command | RemoveTrainerSignature | People/People |  |
| event | TrainerSignatureStored | People/People |  |
| event | TrainerSignatureRemoved | People/People |  |
| subdomain | SessionDelivery |  |  |
| module | Scheduling | Scheduling |  |
| interface | SchedulingApi | Scheduling/Scheduling |  |
| interface | SessionPersistence | Scheduling/Scheduling |  |
| enum | SessionState | Scheduling/Scheduling |  |
| invariant | endNotBeforeStart | Scheduling/Scheduling |  |
| invariant | windowEndsAfterItStarts | Scheduling/Scheduling |  |
| invariant | durationPositive | Scheduling/Scheduling |  |
| value | ExistingTrainerSession | Scheduling/Scheduling |  |
| value | SessionSummary | Scheduling/Scheduling |  |
| value | SessionListItem | Scheduling/Scheduling |  |
| service | TrainerOverlapChecker | Scheduling/Scheduling |  |
| invariant | cohortWithinCapacity | Scheduling/Scheduling |  |
| invariant | inPersonHasLocation | Scheduling/Scheduling |  |
| invariant | remoteHasMeetingUrl | Scheduling/Scheduling |  |
| invariant | completedSessionHasATrainer | Scheduling/Scheduling |  |
| query | ListSessions | Scheduling/Scheduling |  |
| query | ListUpcomingSessions | Scheduling/Scheduling |  |
| event | AttendanceSigned | Scheduling/Scheduling |  |
