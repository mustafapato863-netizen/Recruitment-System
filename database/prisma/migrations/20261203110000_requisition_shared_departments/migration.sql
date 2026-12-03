CREATE TABLE "vacancy_request_departments" (
    "vacancyRequestId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    CONSTRAINT "vacancy_request_departments_pkey" PRIMARY KEY ("vacancyRequestId", "departmentId"),
    CONSTRAINT "vacancy_request_departments_vacancyRequestId_fkey" FOREIGN KEY ("vacancyRequestId")
        REFERENCES "vacancy_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "vacancy_request_departments_departmentId_fkey" FOREIGN KEY ("departmentId")
        REFERENCES "master_data_values"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "vacancy_request_departments_departmentId_idx"
    ON "vacancy_request_departments"("departmentId");
