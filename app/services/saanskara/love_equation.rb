# frozen_string_literal: true

module Saanskara
  class LoveEquation
    SoulState = Data.define(:vitality, :phase, :ego)
    Moment    = Data.define(:dt, :soul_a, :soul_b, :dharma, :vulnerability)

    RASA_MAP = [
      { range: (..0),          name: "Raudra / Vibhatsa", subtitle: "Phase Cancellation (Out of Sync)", color: "text-red-500" },
      { range: (0..25),        name: "Shanta Rasa",       subtitle: "Peaceful Coexistence",             color: "text-sky-400" },
      { range: (25..250),      name: "Hasya & Kama",      subtitle: "Playful Warmth & Affection",       color: "text-amber-400" },
      { range: (250..10_000),  name: "Shringara Rasa",    subtitle: "Deep Creative & Romantic Resonance", color: "text-pink-500" },
      { range: (10_000..),     name: "Parama Prema",      subtitle: "Advaita Singularity (1 ⊗ 1 = 1)",  color: "text-purple-400" }
    ].freeze

    def initialize(nishkama_grace: 1.0, neglect_decay: 0.01, lila_frequency: 0.5)
      @kappa = nishkama_grace.to_f
      @gamma = neglect_decay.to_f
      @omega = lila_frequency.to_f
      @samskaras = []
    end

    def add_moment(dt: 1.0, soul_a:, soul_b:, dharma: 1.0, vulnerability: 0.5)
      @samskaras << [
        dt.to_f,
        soul_a.vitality.to_f, soul_a.phase.to_f,
        soul_b.vitality.to_f, soul_b.phase.to_f,
        dharma.to_f, vulnerability.to_f,
        soul_a.ego.to_f, soul_b.ego.to_f
      ]
      self
    end

    def compute
      SpandaLoader.load! unless Object.const_defined?(:SpandaEngine)

      magnitude, lila_re, lila_im = ::SpandaEngine.integrate_love_field(
        @samskaras, @kappa, @gamma, @omega
      )

      rasa = RASA_MAP.find { |r| r[:range].cover?(magnitude) }

      {
        magnitude: magnitude.round(3),
        lila_vector: Complex(lila_re.round(3), lila_im.round(3)).to_s,
        rasa: rasa[:name],
        subtitle: rasa[:subtitle],
        ui_color: rasa[:color],
        backend: ::SpandaEngine.respond_to?(:backend) ? ::SpandaEngine.backend : :native_rust_c,
        advaita_singularity: magnitude >= 10_000
      }
    end
  end
end
