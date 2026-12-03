# 러블리

> 마음이 머무는 작은 집, **러블리**
> 누구나 마음을 남기는 **💬 소통 공간**과, 둘만 들어가는 **🔒 비밀 공간**을 한 페이지에 담았습니다.

빌드 도구 없이 동작하는 순수 HTML/CSS/JavaScript 사이트입니다. Supabase를 연결하면 실제 서비스가 되고, 연결하지 않아도 브라우저 저장소로 화면을 미리 볼 수 있습니다.

---

## 1. 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면의 뼈대 (상단 탭, 비밀 공간 서브 탭, 소통 공간, 모달·사진 크게 보기) |
| `styles.css` | 로즈·크림 테마, 라이트/다크 모드, 모바일·데스크톱 반응형 |
| `app.js` | 화면 동작 전체 (데모 모드 + Supabase 연동, XSS 안전 렌더링) |
| `config.js` | **Supabase 주소와 anon 키를 넣는 곳** (유일한 설정 파일) |
| `supabase-schema.sql` | 테이블·RPC·RLS 보안 정책 전체 SQL (SQL Editor에 붙여 실행) |
| `README.md` | 이 문서 |

`previews/` 폴더에는 화면 미리보기 이미지가 들어 있습니다. 배포할 때는 없어도 됩니다.

---

## 2. 먼저 미리보기 (Supabase 없이)

1. `index.html`을 브라우저로 엽니다. (폴더째 열어도 되고, 파일을 더블클릭해도 됩니다.)
2. 맨 위에 **미리보기(데모) 모드** 안내가 보입니다.
3. 글쓰기 · 댓글 · 하트 · 수정/삭제(4자리 비밀번호)를 그대로 눌러 볼 수 있습니다.
4. **비밀 공간** 탭에서는 아무 이메일과 4자리 이상 비밀번호로 들어가 볼 수 있습니다. (예: `me@example.com` / `1234`)

데모에서 쓴 글은 이 브라우저의 `localStorage`에만 저장되며, 다른 사람에게 보이지 않습니다. 안내 배너의 **데모 비우기** 버튼을 누르면 데모 데이터가 모두 지워집니다.

> 데모 모드는 화면 확인용입니다. 실제 서비스에서는 아래 3번 과정으로 Supabase를 연결하세요.

---

## 3. 실제 서비스로 전환 (Supabase, 무료)

### 3-1. Supabase 프로젝트 만들기

1. <https://supabase.com> 에서 무료 계정으로 로그인합니다.
2. **New project** → 이름(예: `lovely`), 비밀번호, 지역(가까운 곳: `Northeast Asia (Seoul)`)을 정합니다.
3. 프로젝트가 준비될 때까지 1~2분 기다립니다.

### 3-2. 스키마 실행

1. 왼쪽 메뉴 **SQL Editor** → **New query**.
2. `supabase-schema.sql` 파일 내용 **전체**를 붙여 넣고 **Run**.
3. `Success. No rows returned`가 나오면 완료입니다.
   - 여러 번 실행해도 안전하게 작성되어 있습니다.
   - 이 스키마는 비밀 공간의 새 메뉴용 테이블(`lovely_memories`, `lovely_projects`, `lovely_practice_links`)과 **비공개 사진 버킷 `lovely-memories`** 도 함께 만듭니다. 이미 Supabase를 쓰고 있다면 이 파일을 다시 한 번 실행하기만 하면 됩니다.

### 3-3. 둘만의 계정 만들기

1. **Authentication → Providers → Email** 에서
   - **Confirm email**을 **끄기**(OFF)로 둡니다. (켜 두면 로그인 전에 메일 확인이 필요합니다.)
   - **Allow new users to sign up**은 꺼 두어도 됩니다. 계정은 관리자가 직접 만듭니다.
2. **Authentication → Users → Add user**로 **두 사람의 이메일과 비밀번호**를 각각 만듭니다.
   - 비밀번호는 6자 이상이어야 합니다.
3. SQL Editor에서 아래를 실행해 두 사람의 이메일을 **허용 명단**에 넣습니다.

```sql
insert into public.lovely_allowed_users (email, display_name)
values
  ('you@example.com',    '나'),
  ('partner@example.com','상대')
on conflict (email) do nothing;
```

> `display_name`은 비밀 공간 인사말 등에 쓰입니다. 앱에서 로그인한 계정의 **User Metadata**에 `display_name`을 넣어도 같은 이름이 표시됩니다.
> 명단에 없는 계정은 로그인해도 비밀 공간의 **어떤 데이터도 읽거나 쓸 수 없습니다** (RLS).

### 3-4. `config.js` 채우기

Supabase 대시보드 **Project Settings → API**에서 두 값을 복사합니다.

```js
window.LOVELY_CONFIG = {
  supabaseUrl: "https://xxxxxxxxxxxx.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9....",

  site: {
    title: "러블리",
    tagline: "우리만의 작은 공간",
  },

  secret: {
    defaultTitle: "우리의 첫날",
    defaultStartDate: "", // 예: "2024-05-20"
  },
};
```

- **`anon public` 키만** 넣으세요. `service_role`(비밀 키)은 절대 넣지 마세요.
- anon 키는 원래 브라우저에 공개되는 키입니다. 실제 보안은 SQL에 들어 있는 **RLS 정책**이 담당합니다.
- 주소와 키를 넣고 새로고침하면 안내 배너가 사라지고 실제 서비스로 동작합니다.

### 3-5. 확인

1. 소통 공간에서 글을 쓰고, 새로고침해도 남아 있는지 확인합니다.
2. 비밀 공간에서 두 계정으로 각각 로그인해, 서로의 기록이 보이는지 확인합니다.
3. 세 번째(명단에 없는) 계정으로 로그인하면 초대된 계정만 들어올 수 있다는 안내와 함께 로그아웃되는지 확인합니다.

---

## 4. 무료 배포

정적 파일만 있으므로 어디든 올릴 수 있습니다. **HTTPS가 자동으로 붙는 무료 호스팅**을 권장합니다.

### 방법 A. GitHub Pages (무료, 공개 저장소)

1. GitHub에 로그인 → **New repository** → 이름 `lovely` → **Public** → Create.
2. `site-lovely` 폴더 안의 파일을 저장소 루트에 업로드합니다.
   (`index.html`, `styles.css`, `app.js`, `config.js`, `supabase-schema.sql`, `README.md`)
   - `supabase-schema.sql`과 `README.md`는 사이트 동작에 필요 없지만 함께 두어도 됩니다.
3. **Settings → Pages → Build and deployment**
   - Source: **Deploy from a branch**
   - Branch: **main** / 폴더: **/(root)** → Save.
4. 1~2분 뒤 `https://아이디.github.io/lovely/` 주소로 열립니다.

> GitHub 무료 계정의 Pages는 **공개 저장소**여야 합니다. `config.js`의 anon 키는 공개되어도 안전하지만, 그래도 주소와 키를 숨기고 싶다면 방법 B를 쓰세요.

### 방법 B. Netlify Drop (무료, 계정만 있으면 가장 빠름)

1. <https://app.netlify.com/drop> 에 `site-lovely` 폴더를 통째로 끌어다 놓습니다.
2. 바로 `https://....netlify.app` 주소가 나옵니다.
3. 사이트 이름 변경: **Site configuration → Change site name**.

### 방법 C. Cloudflare Pages / Vercel

- Cloudflare Pages: **Create a project → Direct Upload**으로 폴더 업로드.
- Vercel: **Add New → Project → Deploy** (프레임워크 없음 / Other).
- 둘 다 무료 HTTPS 주소를 줍니다.

### 배포 후

- 주소를 두 사람에게 알려 주고, 비밀 공간은 각자 만든 계정으로 로그인하게 합니다.
- 커스텀 도메인을 쓰려면 각 호스팅의 **Custom domain** 메뉴에서 연결합니다.
- Supabase 무료 플랜은 **7일간 요청이 없으면 프로젝트가 일시 정지**될 수 있습니다. 대시보드에서 **Restore**를 누르면 다시 살아납니다. 자주 쓰는 사이트라면 유료 플랜이나 주기적 접속으로 예방할 수 있습니다.

---

## 5. 무엇이 들어 있나

### 💬 소통 공간 (로그인 없이)

- 닉네임 + 숫자 4자리 비밀번호로 글 작성
- 글 목록 최신순 · **더 보기** 페이지네이션
- 댓글 작성/삭제 (댓글도 4자리 비밀번호)
- 하트 좋아요 (브라우저별 1회, 다시 누르면 취소)
- 내가 쓴 글 **수정/삭제** — 비밀번호 검증은 서버 RPC에서 합니다
- 모든 사용자 입력은 `textContent`로만 출력 → **XSS 불가**
- 비밀번호는 `pgcrypto` **bcrypt 해시**로만 저장되고, 목록 응답에 절대 포함되지 않습니다

### 🔒 비밀 공간 (초대된 두 사람만)

- Supabase Auth 이메일/비밀번호 로그인
- 로그인 전에는 **잠금 화면만** 보이고, 비밀 데이터는 클라이언트에 하드코딩되어 있지 않습니다
- 로그인하면 **세 개의 서브 탭**이 보입니다: `💌 비밀 피드` / `📸 추억 앨범` / `💃 프로젝트 · 연습실`
- 둘만의 글(💌)과 쪽지(📝) 작성 · 수정 · 삭제 (자기 글만)
- **기념일 / D-day 위젯**: 이름과 시작일을 설정하면 `N일째`, 다음 기념일(`100일 · D-12`)을 계산
- RLS로 `lovely_allowed_users`에 등록된 이메일만 조회·작성 가능
- 기념일 설정은 두 사람 모두 바꿀 수 있습니다

#### 📸 추억 앨범

- 사진 파일을 골라 **날짜 + 한 줄 기록**을 붙여 담습니다 (카드 그리드 갤러리)
- 사진은 올릴 때 브라우저에서 자동으로 줄여 저장합니다 (긴 변 1600px, JPEG, 최대 15MB 입력)
- 카드를 누르면 **크게 보기**가 열리고, ✕로 지울 수 있습니다
- 실제 서비스에서는 사진이 **비공개 Storage 버킷 `lovely-memories`** 에 저장되고, 화면에는 1시간짜리 **서명 URL**만 쓰입니다
- 미리보기(데모) 모드에서는 사진이 이 브라우저의 `localStorage`에만 들어갑니다

#### 💃 프로젝트 · 연습실

- 프로젝트: 분류(공연·연습·안무 등) · 제목 · 기간(시작/종료)을 넣어 추가하고, 체크박스로 완료를 표시합니다
- 목록은 진행 중이 위, 완료가 아래로 정렬되고, **전체 / 진행 중 / 완료**로 걸러 볼 수 있으며 위에 진행률 막대가 보입니다
- 연습 영상 링크: 제목 + 주소를 모아 두고 누르면 새 창에서 엽니다
- 링크는 **`http:` / `https:` 주소만** 열립니다. 그 밖의 주소(`javascript:` 등)는 추가 단계에서 거부되고, 이미 들어 있는 값도 링크 없이 표시됩니다

### 디자인

- 로즈·크림 팔레트, 부드러운 그림자와 둥근 카드
- **라이트/다크 모드** (시스템 설정을 따르고, 상단 ☾/☀ 버튼으로 직접 전환, 선택은 저장됨)
- 모바일 우선 반응형 (320px ~ 데스크톱), iOS 안전 영역 대응
- 키보드 포커스, 스크린리더 레이블, `prefers-reduced-motion` 대응

---

## 6. 보안 메모 (꼭 읽어 주세요)

- **anon 키는 공개 키입니다.** `config.js`에 넣고 GitHub에 올려도 됩니다. 절대 넣으면 안 되는 것은 **`service_role` 키**입니다.
- 공개 게시판의 4자리 비밀번호는 **가벼운 장치**입니다. 10,000가지 경우의 수뿐이라 마음먹고 대입하면 뚫릴 수 있습니다. 이름·연락처·주소 같은 민감한 정보는 쓰지 마세요.
- 진짜 비밀 이야기는 **비밀 공간**에 쓰세요. 이곳은 Supabase Auth + RLS로 보호됩니다.
- **추억 앨범 사진은 비공개 버킷(`lovely-memories`)에 두고 서명 URL로만 보여 줍니다.** 이 버킷을 Public으로 바꾸면 사진 주소를 아는 사람은 누구나 볼 수 있게 됩니다.
- 사이트 코드에는 개인 일정 · 프로젝트 원문 · 사진이 들어 있지 않습니다. 모두 로그인한 뒤 DB와 Storage에서 불러옵니다.
- 공개 게시판 테이블은 RLS와 권한 회수로 직접 접근을 막고, 검증된 RPC로만 읽고 씁니다. 비밀번호 해시는 어떤 응답에도 나오지 않습니다.
- 스팸·도배가 걱정되면 Supabase의 **Rate Limits** 또는 별도 CAPTCHA를 추가할 수 있습니다. (기본 제공 범위에는 없습니다.)
- 백업: Supabase 무료 플랜은 자동 백업이 제한적입니다. 중요한 기록은 주기적으로 내보내 두세요. (SQL Editor에서 `select * from ...` 결과를 CSV로 저장)

---

## 7. 꾸미기

- **색 바꾸기**: `styles.css` 맨 위 `:root`의 `--rose`, `--bg`, `--surface` 값을 바꾸면 전체 톤이 바뀝니다. 다크 모드는 `html[data-theme="dark"]` 블록입니다.
- **사이트 이름/소개**: `index.html`의 `<title>`, `.brand-title`, `.brand-tagline`과 `config.js`의 `site` 값을 함께 바꿔 주세요.
- **기본 기념일**: `config.js`의 `secret.defaultTitle`, `secret.defaultStartDate`에 넣어 두면 첫 로그인부터 D-day가 계산됩니다. (사용자가 화면에서 바꿀 수 있습니다.)
- **탭 이름**: `index.html`의 `#tab-talk`, `#tab-secret` 안의 글자를 바꿉니다.
- **세 번째 사람 허용**: `lovely_allowed_users`에 이메일을 추가하면 됩니다. (화면 문구의 "두 사람"은 직접 바꿔 주세요.)

---

## 8. 문제 해결

| 증상 | 확인할 것 |
| --- | --- |
| `relation "lovely_posts" does not exist` | `supabase-schema.sql`을 SQL Editor에서 실행하지 않았습니다. |
| `permission denied for table ...` | 공개 게시판은 정상입니다. 비밀 공간이면 `lovely_allowed_users`에 이메일이 있는지 확인하세요. |
| 로그인 시 `Email not confirmed` | Supabase **Authentication → Providers → Email → Confirm email**을 끄거나, 메일함에서 확인 링크를 누르세요. |
| 로그인은 되는데 비밀 공간이 비어 있음 | 허용 명단 이메일과 로그인 이메일의 철자가 같은지 확인하세요. |
| `Invalid API key` / `Invalid supabaseUrl` | `config.js`의 주소와 anon 키를 다시 복사하세요. |
| 배너가 계속 보임 | `config.js`의 두 값이 비어 있거나, CDN을 불러오지 못한 경우입니다. 새로고침하거나 네트워크를 확인하세요. |
| 사진을 올리면 `Bucket not found` | `supabase-schema.sql`을 다시 실행해 `lovely-memories` 버킷을 만드세요. (Storage → Buckets에서 직접 만들어도 됩니다. 이름 `lovely-memories`, **Public 끄기**) |
| 사진을 올리면 `new row violates row-level security policy` | 로그인한 이메일이 `lovely_allowed_users`에 있는지 확인하세요. |
| 미리보기 모드에서 사진을 담으면 저장 공간이 가득 찼다고 나옴 | 데모는 브라우저 저장소를 씁니다. 배너의 **데모 비우기**로 정리하거나 Supabase를 연결하세요. |
| 예전에 넣은 영상 링크가 열리지 않음 | `http`/`https`가 아닌 주소는 열리지 않습니다. 삭제하고 올바른 주소로 다시 추가하세요. |
| 데모 데이터를 지우고 싶음 | 안내 배너의 **데모 비우기** 또는 브라우저 개발자도구 → Application → Local Storage에서 `lovely.demo.v1` 삭제. |
| 글꼴이 다르게 보임 | Google Fonts(고운바탕)를 불러오지 못하면 시스템 글꼴로 대체됩니다. 오프라인에서도 동작합니다. |

---

## 9. 기술 메모

- 프레임워크·빌드 없음: 파일을 올리면 끝.
- Supabase JS는 설정이 있을 때만 CDN에서 불러옵니다. (`@supabase/supabase-js@2`)
- 공개 게시판 RPC
  - `lovely_create_post`, `lovely_update_post`, `lovely_delete_post`
  - `lovely_list_posts`, `lovely_list_comments`, `lovely_create_comment`, `lovely_delete_comment`
  - `lovely_toggle_like`
- 비밀 공간은 테이블 + RLS (`lovely_secret_posts`, `lovely_settings`, `lovely_memories`, `lovely_projects`, `lovely_practice_links`, `lovely_is_allowed()`)와 Storage 버킷 `lovely-memories`
- 사진은 캔버스로 줄여 JPEG로 올리고, DB에는 파일 경로만 둡니다. 화면에는 `createSignedUrls`로 만든 서명 URL만 넣습니다.
- 영상 링크는 `new URL()`로 파싱해 `http:`/`https:`만 통과시키고, `createElement('a')` + `textContent`로 그립니다.
- 모든 사용자 입력은 DOM에 넣을 때 `textContent`만 사용하며, `innerHTML`은 코드 전체에서 쓰지 않습니다.

즐겁게 쓰세요. ♥
