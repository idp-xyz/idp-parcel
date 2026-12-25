-- 哪条信号归到哪件异常案件，以及案件上引了哪些证据。
--
-- 信号与案件是两个对象，各有自己的标识与历史；一件案件是为哪条信号立的、后来又有哪几条并进来，记在这里，不写进任何一边。
-- 一条信号至多归一件案件：主键就是发作期。归法三种：分诊规则命中当场立的（没有人）、人立的、人并进来的；后两种必有经办人与
-- 缘故。一件案件只为一条信号而立，其余都是并进来的。

CREATE TABLE visibility_exception.case_signal (
    tenant_id  text        NOT NULL,
    episode_id text        NOT NULL,
    case_id    text        NOT NULL,

    linkage    text        NOT NULL,
    grounds    text,
    linked_by  text,
    linked_at  timestamptz NOT NULL,

    CONSTRAINT case_signal_pkey PRIMARY KEY (tenant_id, episode_id),
    CONSTRAINT case_signal_case_exists
        FOREIGN KEY (tenant_id, case_id) REFERENCES visibility_exception.exception_case (tenant_id, case_id),
    CONSTRAINT case_signal_episode_exists
        FOREIGN KEY (episode_id) REFERENCES visibility_exception.signal_episode (episode_id),
    CONSTRAINT case_signal_not_blank
        CHECK (btrim(tenant_id) <> '' AND btrim(episode_id) <> '' AND btrim(case_id) <> ''),
    CONSTRAINT case_signal_linkage_closed_set
        CHECK (linkage IN ('AUTO_ESTABLISHED', 'ESTABLISHED', 'ATTACHED')),
    CONSTRAINT case_signal_people_follow_linkage
        CHECK (
            (linkage = 'AUTO_ESTABLISHED' AND linked_by IS NULL AND grounds IS NULL)
            OR (linkage <> 'AUTO_ESTABLISHED'
                AND linked_by IS NOT NULL AND btrim(linked_by) <> ''
                AND grounds IS NOT NULL AND btrim(grounds) <> '')
        )
);

CREATE UNIQUE INDEX case_signal_one_founding_signal
    ON visibility_exception.case_signal (tenant_id, case_id)
    WHERE linkage <> 'ATTACHED';

CREATE INDEX case_signal_by_case
    ON visibility_exception.case_signal (tenant_id, case_id, linked_at);

-- 先前立的案件都是分诊命中当场立的：根对象就是信号的包裹，建立时刻与分诊时刻是同一个值。两边各只对得上一条时才补，
-- 对不上的留空——页面照实说没记是哪条信号立的。
INSERT INTO visibility_exception.case_signal (tenant_id, episode_id, case_id, linkage, linked_at)
SELECT tenant_id, episode_id, case_id, 'AUTO_ESTABLISHED', established_at
  FROM (
    SELECT held.tenant_id, episode.episode_id, held.case_id, held.established_at,
           count(*) OVER (PARTITION BY held.tenant_id, held.case_id) AS signals_of_case,
           count(*) OVER (PARTITION BY held.tenant_id, episode.episode_id) AS cases_of_signal
      FROM visibility_exception.exception_case AS held
      JOIN visibility_exception.signal_episode AS episode
        ON episode.tenant_id = held.tenant_id
       AND episode.parcel_ref = held.root_parcel
      JOIN visibility_exception.triage_conclusion AS triage
        ON triage.episode_id = episode.episode_id
       AND triage.outcome = 'AUTO_ESTABLISH'
       AND triage.triaged_at = held.established_at
  ) AS paired
 WHERE signals_of_case = 1 AND cases_of_signal = 1;

-- 案件引用的证据。证据项是被引的本体，引用记在引用方这一侧；同一项证据可以被几件案件引用。label 是这件案件上管它叫什么
-- （签收单照片、货损照片），材料本体不在本产品里。
CREATE TABLE visibility_exception.case_evidence (
    tenant_id   text        NOT NULL,
    case_id     text        NOT NULL,
    evidence_id text        NOT NULL,

    label       text        NOT NULL,
    cited_by    text        NOT NULL,
    cited_at    timestamptz NOT NULL,

    CONSTRAINT case_evidence_pkey PRIMARY KEY (tenant_id, case_id, evidence_id),
    CONSTRAINT case_evidence_case_exists
        FOREIGN KEY (tenant_id, case_id) REFERENCES visibility_exception.exception_case (tenant_id, case_id),
    CONSTRAINT case_evidence_item_exists
        FOREIGN KEY (tenant_id, evidence_id) REFERENCES visibility_exception.evidence_item (tenant_id, evidence_id),
    CONSTRAINT case_evidence_not_blank
        CHECK (btrim(label) <> '' AND btrim(cited_by) <> '')
);

-- 队里按等得最久的排；同一件包裹上还有没有没关的案件，立案与并案前都要看。
CREATE INDEX exception_case_by_tenant_phase
    ON visibility_exception.exception_case (tenant_id, phase, established_at, case_id);
CREATE INDEX exception_case_by_tenant_parcel
    ON visibility_exception.exception_case (tenant_id, root_parcel);
CREATE INDEX exception_case_by_tenant_main
    ON visibility_exception.exception_case (tenant_id, merged_into)
    WHERE merged_into IS NOT NULL;
