-- Legacy combined Handmade offer schema, TEST ONLY.
-- Do not apply to handmade_shop:3306 without separate approval and backup.
-- No existing quotation is linked to an inferred sample; new design_sample_id values remain NULL.
-- Completion days are stored as an explicit line in quotations.note, so no extra column is needed.
-- Run only after the metadata preflight documented in the migration test.

ALTER TABLE design_samples
  ADD UNIQUE KEY uq_legacy_sample_scope (id, custom_request_id);

ALTER TABLE quotations
  ADD COLUMN design_sample_id BIGINT(20) NULL DEFAULT NULL AFTER custom_request_id;

ALTER TABLE quotations
  ADD UNIQUE KEY uq_legacy_quote_sample_scope (design_sample_id, custom_request_id);

ALTER TABLE quotations
  ADD CONSTRAINT fk_legacy_quote_sample_scope
  FOREIGN KEY (design_sample_id, custom_request_id)
  REFERENCES design_samples (id, custom_request_id)
  ON UPDATE RESTRICT
  ON DELETE RESTRICT;
