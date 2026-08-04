-- Community DB: 오늘의 질문 발행 통로.
--
-- 0002는 ethos_app에서 daily_questions의 INSERT/UPDATE/DELETE를 회수했다. 의도는
-- "앱이 마음대로 만들거나 지울 수 없다"였는데, 운영자 API도 같은 앱 역할로 돌기 때문에
-- 발행·취소 엔드포인트가 통째로 막혀 있었다 — `500 permission denied`. 온콜 점검표가
-- "depth가 7 미만이면 그날 채운다"며 안내하는 curl이 실행되지 않는 상태였다.
--
-- 권한을 통째로 되돌리는 대신 통로를 하나 낸다. search_memories()와 같은 방식이다
-- (ADR-0005): 규칙을 함수가 들고 있으므로 애플리케이션 버그로 일반 INSERT가 새어
-- 들어갈 수 없고, "하루에 하나"·"지난 날짜 금지"·"발행된 것은 취소 불가"가 앱이 아니라
-- DB에서 강제된다.
--
-- search_path를 고정하는 이유: SECURITY DEFINER는 소유자 권한으로 돌기 때문에,
-- 호출자가 search_path를 바꿔 같은 이름의 테이블을 앞에 놓으면 그쪽에 쓰게 된다.

CREATE FUNCTION publish_daily_question(p_question text, p_type text, p_date date)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id uuid;
BEGIN
  -- 지난 날짜에는 아무도 답할 수 없다. 피드만 어지럽힌다.
  IF p_date < current_date THEN
    RETURN NULL;
  END IF;

  INSERT INTO daily_questions (question, question_type, publish_date)
  VALUES (p_question, p_type, p_date)
  ON CONFLICT (publish_date) DO NOTHING
  RETURNING id INTO v_id;

  -- 날짜가 이미 찼으면 NULL이다. 두 실패를 호출자가 구분해야 하므로 사유는 나누지
  -- 않고, 호출자가 publish_date를 다시 조회해 어느 쪽인지 판단한다 (SELECT는 열려 있다).
  RETURN v_id;
END;
$$;

CREATE FUNCTION unpublish_daily_question(p_id uuid)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH deleted AS (
    DELETE FROM daily_questions
     WHERE id = p_id AND publish_date > current_date
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM deleted);
$$;

-- 함수는 기본적으로 PUBLIC에 EXECUTE가 열려 있다. 통로를 냈다는 말이 아무나
-- 지나가도 된다는 뜻은 아니므로 회수하고 앱 역할에만 준다.
REVOKE ALL ON FUNCTION publish_daily_question(text, text, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION unpublish_daily_question(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publish_daily_question(text, text, date) TO ethos_app;
GRANT EXECUTE ON FUNCTION unpublish_daily_question(uuid) TO ethos_app;
