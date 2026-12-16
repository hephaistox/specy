# Domain model gap: extracted against reference

reference: subjects/trainings/reference/trainings.domain (159 elements)
extracted: runs/20261116-01/3-domain/codegraph-facts-cli/out (254 elements)

| family | reference | extracted | found | recall | precision |
|---|---:|---:|---:|---:|---:|
| agreement | 1 | 0 | 0 |   0.0% |   n/a |
| context | 4 | 5 | 4 | 100.0% |  80.0% |
| enum | 7 | 16 | 7 | 100.0% |  43.8% |
| event | 51 | 55 | 49 |  96.1% |  89.1% |
| interface | 0 | 13 | 0 |   n/a |   0.0% |
| invariant | 7 | 13 | 1 |  14.3% |   7.7% |
| machine | 4 | 4 | 4 | 100.0% | 100.0% |
| message | 48 | 69 | 45 |  93.8% |  65.2% |
| module | 5 | 5 | 0 |   0.0% |   0.0% |
| reaction | 0 | 1 | 0 |   n/a |   0.0% |
| service | 1 | 3 | 0 |   0.0% |   0.0% |
| structure | 31 | 39 | 30 |  96.8% |  76.9% |
| subdomain | 0 | 7 | 0 |   n/a |   0.0% |
| **all** | 159 | 230 | 140 |  88.1% |  60.9% |

Among the pairs found: construct agrees 75/75; fields recall  92.7% precision  80.3%; enum members recall 100.0%; states recall 100.0%.

Names the model changed and kept the code's name beside: 0 (0 are names the reference knows); markers on a line declaring nothing: 0.

## In the reference, not extracted (19)

| construct | name | where | label |
|---|---|---|---|
| module | Programs | Catalog |  |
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

## Extracted, not in the reference (90)

| construct | name | where | label |
|---|---|---|---|
| subdomain | PaymentTracking |  |  |
| subdomain | AccountingPackage |  |  |
| module | Accounting | Accounting |  |
| interface | AccountingApi | Accounting/Accounting |  |
| interface | PaymentPersistence | Accounting/Accounting |  |
| interface | PennylaneGateway | Accounting/Accounting |  |
| service | PennylaneAdapter | Accounting/Accounting |  |
| query | FindPaymentsBySession | Accounting/Accounting |  |
| query | FindPaymentsByClient | Accounting/Accounting |  |
| subdomain | TrainingCatalog |  |  |
| module | Catalog | Catalog |  |
| interface | CatalogApi | Catalog/Catalog |  |
| interface | ProgramPersistence | Catalog/Catalog |  |
| invariant | choiceQuestionNeedsOptions | Catalog/Catalog |  |
| invariant | scaleQuestionNeedsItemsAndLevels | Catalog/Catalog |  |
| invariant | sectionNotEmpty | Catalog/Catalog |  |
| invariant | questionnaireNotEmpty | Catalog/Catalog |  |
| value | ProgramSummary | Catalog/Catalog |  |
| query | ListPrograms | Catalog/Catalog |  |
| query | SearchPrograms | Catalog/Catalog |  |
| query | GetProgram | Catalog/Catalog |  |
| subdomain | QualiopiCompliance |  |  |
| subdomain | DocumentDelivery |  |  |
| context | Compliance |  |  |
| module | Compliance | Compliance |  |
| interface | ComplianceApi | Compliance/Compliance |  |
| interface | CompliancePersistence | Compliance/Compliance |  |
| interface | DocumentRendering | Compliance/Compliance |  |
| interface | EmailDelivery | Compliance/Compliance |  |
| enum | DocumentQualiopi | Compliance/Compliance |  |
| enum | DocumentKind | Compliance/Compliance |  |
| enum | EtatDocument | Compliance/Compliance |  |
| enum | ConventionState | Compliance/Compliance |  |
| enum | SurveyState | Compliance/Compliance |  |
| enum | EtatEvaluationBesoins | Compliance/Compliance |  |
| enum | TrainerRatingCriterion | Compliance/Compliance |  |
| enum | ContentRatingCriterion | Compliance/Compliance |  |
| enum | SessionState | Compliance/Compliance |  |
| value | GeneralFeedback | Compliance/Compliance |  |
| value | EntreeDocument | Compliance/Compliance |  |
| value | RenderedDocument | Compliance/Compliance |  |
| service | DocumentRenderer | Compliance/Compliance |  |
| service | EmailSender | Compliance/Compliance |  |
| reaction | IssueAttestationsOnSessionCompleted | Compliance/Compliance |  |
| invariant | stateFollowsSignatures | Compliance/Compliance |  |
| entity | RegistreDocumentsQualiopi | Compliance/Compliance |  |
| query | FindConventionBySession | Compliance/Compliance |  |
| query | FindAttestationsBySession | Compliance/Compliance |  |
| query | FindSurveyOfLearner | Compliance/Compliance |  |
| query | FindNeedsEvaluationOfLearner | Compliance/Compliance |  |
| query | FindEvaluationOfLearner | Compliance/Compliance |  |
| query | GetDocumentRegister | Compliance/Compliance |  |
| command | CreateSurveysForSession | Compliance/Compliance |  |
| command | SendConvocations | Compliance/Compliance |  |
| command | SendCertificats | Compliance/Compliance |  |
| event | SurveyCreated | Compliance/Compliance |  |
| event | ConvocationsSent | Compliance/Compliance |  |
| event | CertificatsSent | Compliance/Compliance |  |
| subdomain | PartiesDirectory |  |  |
| module | People | People |  |
| interface | PeopleApi | People/People |  |
| interface | PeoplePersistence | People/People |  |
| value | EmailAddress | People/People |  |
| invariant | kindMatchesLength | People/People |  |
| value | TrainerSignature | People/People |  |
| invariant | usernameFormat | People/People |  |
| query | ListClients | People/People |  |
| command | StoreTrainerSignature | People/People |  |
| command | RemoveTrainerSignature | People/People |  |
| event | TrainerSignatureStored | People/People |  |
| event | TrainerSignatureRemoved | People/People |  |
| subdomain | SessionDelivery |  |  |
| module | Scheduling | Scheduling |  |
| interface | SchedulingApi | Scheduling/Scheduling |  |
| interface | SessionPersistence | Scheduling/Scheduling |  |
| invariant | datesOrdered | Scheduling/Scheduling |  |
| invariant | timesOrdered | Scheduling/Scheduling |  |
| invariant | durationPositive | Scheduling/Scheduling |  |
| value | SessionSummary | Scheduling/Scheduling |  |
| value | SessionListItem | Scheduling/Scheduling |  |
| invariant | cohortWithinCapacity | Scheduling/Scheduling |  |
| invariant | completedSessionHasDate | Scheduling/Scheduling |  |
| query | GetSession | Scheduling/Scheduling |  |
| query | ListSessions | Scheduling/Scheduling |  |
| query | FindUpcomingSessions | Scheduling/Scheduling |  |
| query | FindSessionsByTrainer | Scheduling/Scheduling |  |
| query | FindSessionsByClient | Scheduling/Scheduling |  |
| query | FindSessionsByLearner | Scheduling/Scheduling |  |
| query | FindSessionsByProgram | Scheduling/Scheduling |  |
| event | AttendanceSigned | Scheduling/Scheduling |  |
