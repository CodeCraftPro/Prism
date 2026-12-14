'use client';

import React from 'react';
import { Star } from 'lucide-react';
import { TextAnimationCollection } from './TextAnimationCollection';
import WarpText from './reactbits/WarpText';
import StarBorder from './reactbits/StarBorder';
import Magnet from './reactbits/Magnet';
import styles from './PrismHero.module.css';

interface PrismHeroProps {
  hasFilteredEmpty: boolean;
  onBrowseFolder: () => void;
  onStartScan: () => void;
  hasFolderInput: boolean;
  onResetFilters?: () => void;
}

export default function PrismHero({
  hasFilteredEmpty,
  onBrowseFolder,
  onResetFilters,
}: PrismHeroProps) {
  if (hasFilteredEmpty) {
    return (
      <div className={styles.heroWrap}>
        <div className={styles.emptyCard}>
          <h2 className={styles.emptyTitle}>No files match your active filters</h2>
          <p className={styles.emptyText}>
            The scanned library has no visible files under the current search, type, tag, or quality filters.
          </p>
          <div className={styles.ctaWrap} style={{ marginTop: '0.5rem' }}>
            {onResetFilters && (
              <StarBorder
                color="#ffffff"
                trailColor="#ffffff"
                duration={4}
                direction="clockwise"
                stars={1}
                trailLength={0.3}
                thickness={1}
                radius={12}
                glow={0.6}
                hover="lap"
                sparkle={false}
                clickPulse
                theme="dark"
                onClick={onResetFilters}
              >
                Reset filters
              </StarBorder>
            )}
            <button type="button" className={styles.plainBtn} onClick={onBrowseFolder}>
              Choose folder
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <section className={styles.heroWrap} aria-label="Prism">
      <div className={styles.introTitleWrap}>
        <TextAnimationCollection
          variant="threeui-intro"
          text="Prism"
          mode="dark"
          hue={0}
          saturation={1}
          brightness={1}
          className={styles.prismIntro}
        />
      </div>

      <div className={styles.warpWrap}>
        <WarpText
          text="Bring clarity to your photo library."
          warpStrength={0.08}
          warpScale={1.7}
          speed={0.55}
          lens="bulge"
          pointerInfluence={0.42}
          pointerStrength={0.38}
          refraction={0.018}
          chromatic={0.35}
          idleDrift={0.2}
          ripple
          clickRipple
          intro
          fontSize="clamp(2.25rem, 5.4vw, 4.6rem)"
          fontWeight={800}
          style={{ height: '124px' }}
          color="#ffffff"
          letterSpacing="-0.045em"
        />
      </div>

      <p className={styles.heroDescription}>
        Scan thousands of photos, uncover memes, flag blurry shots, identify sensitive content, and organise everything effortlessly. All processing happens <strong className={styles.descHighlight}>locally</strong>, keeping your photos <strong className={styles.descHighlight}>private</strong> and your original metadata <strong className={styles.descHighlight}>intact</strong>.
      </p>

      <div className={styles.ctaWrap}>
        <StarBorder
          color="#ffffff"
          trailColor="#ffffff"
          duration={4}
          direction="clockwise"
          stars={1}
          trailLength={0.3}
          thickness={1}
          radius={12}
          glow={0.6}
          hover="lap"
          sparkle={false}
          clickPulse
          theme="dark"
          onClick={onBrowseFolder}
        >
          Get started
        </StarBorder>

        <Magnet padding={100} magnetStrength={2}>
          <a
            href="https://github.com/CodeCraftPro/Prism"
            target="_blank"
            rel="noopener noreferrer"
            className={styles.githubBtn}
          >
            <Star size={15} />
            Star on GitHub
          </a>
        </Magnet>
      </div>
    </section>
  );
}
