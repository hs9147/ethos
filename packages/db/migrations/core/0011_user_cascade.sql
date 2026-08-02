-- Core DB: 사용자 파기 시 하위 데이터가 함께 사라지도록 FK를 고친다.
--
-- 데이터 모델의 "계정 삭제 시 데이터 처리 매트릭스"는 결정·대화·기억·그래프가
-- CASCADE로 파기된다고 적었지만, 초기 마이그레이션이 ON DELETE 절을 빠뜨려
-- users 삭제가 FK 위반으로 실패했다.
--
-- 크레딧 원장(credit_orders, credit_transactions)에는 일부러 CASCADE를 걸지 않는다.
-- 이 둘은 전자상거래법 보존 대상이라 legal_hold로 옮긴 뒤에만 지워져야 한다.
-- CASCADE를 걸면 보존 단계를 건너뛰고 조용히 사라질 수 있다.

ALTER TABLE tenant_members     DROP CONSTRAINT tenant_members_user_id_fkey,
  ADD CONSTRAINT tenant_members_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE consents           DROP CONSTRAINT consents_user_id_fkey,
  ADD CONSTRAINT consents_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE community_member_map DROP CONSTRAINT community_member_map_user_id_fkey,
  ADD CONSTRAINT community_member_map_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE decision_cases     DROP CONSTRAINT decision_cases_created_by_fkey,
  ADD CONSTRAINT decision_cases_created_by_fkey
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE conversation_sessions DROP CONSTRAINT conversation_sessions_user_id_fkey,
  ADD CONSTRAINT conversation_sessions_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE role_profiles      DROP CONSTRAINT role_profiles_user_id_fkey,
  ADD CONSTRAINT role_profiles_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE principles         DROP CONSTRAINT principles_user_id_fkey,
  ADD CONSTRAINT principles_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE memory_items       DROP CONSTRAINT memory_items_user_id_fkey,
  ADD CONSTRAINT memory_items_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE graph_edges        DROP CONSTRAINT graph_edges_user_id_fkey,
  ADD CONSTRAINT graph_edges_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE integration_grants DROP CONSTRAINT integration_grants_user_id_fkey,
  ADD CONSTRAINT integration_grants_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE credit_wallets     DROP CONSTRAINT credit_wallets_user_id_fkey,
  ADD CONSTRAINT credit_wallets_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
