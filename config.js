/* =========================================================
   러블리 설정 파일
   ---------------------------------------------------------
   아래 두 값만 채우면 미리보기(데모) 모드에서 실제 서비스로
   전환됩니다. 값은 Supabase 대시보드의
   [Project Settings] → [API] 에서 복사할 수 있어요.

   - supabaseUrl     : Project URL          예) https://abcdefghijk.supabase.co
   - supabaseAnonKey : anon public API key  예) eyJhbGciOi...

   ⚠️ service_role 키(비밀 키)는 절대 여기에 넣지 마세요.
      anon public 키만 브라우저에 두는 것이 맞습니다.
   ========================================================= */

window.LOVELY_CONFIG = {
  supabaseUrl: "",
  supabaseAnonKey: "",

  site: {
    title: "러블리",
    tagline: "우리만의 작은 공간",
  },

  /* 비밀 공간의 기념일 기본값 (사용자가 화면에서 바꿀 수 있어요) */
  secret: {
    defaultTitle: "우리의 첫날",
    defaultStartDate: "", // 예) "2024-05-20"
  },
};
