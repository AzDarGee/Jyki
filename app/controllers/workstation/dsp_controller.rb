# frozen_string_literal: true

module Workstation
  class DspController < ApplicationController
    include ProjectAclEnforcement
    include WorkstationStateLoader

    def show
      master_out = resolve_master_out_for_show
      return if performed?

      sample_rate = resolve_sample_rate
      signal_type = params[:signal_type].to_i.clamp(0, 3)

      payload = BackendDspService.evaluate(
        master_out: master_out,
        sample_rate: sample_rate,
        signal_type: signal_type
      )

      render json: payload, status: :ok
    end

    def evaluate
      master_out = extract_master_out_payload
      sample_rate = resolve_sample_rate
      signal_type = params[:signal_type].to_i.clamp(0, 3)

      payload = BackendDspService.evaluate(
        master_out: master_out,
        sample_rate: sample_rate,
        signal_type: signal_type
      )

      render json: payload, status: :ok
    end

    def process_audio
      master_out = extract_master_out_payload
      sample_rate = resolve_sample_rate
      signal_type = params[:signal_type].to_i.clamp(0, 3)
      frames = params[:frames].present? ? params[:frames].to_i.clamp(64, JykiDspEngine::MAX_FRAMES) : 512

      raw_left = params[:left]
      raw_right = params[:right]
      left_samples = raw_left.is_a?(Array) ? raw_left.first(JykiDspEngine::MAX_FRAMES) : nil
      right_samples = raw_right.is_a?(Array) ? raw_right.first(JykiDspEngine::MAX_FRAMES) : nil

      payload = BackendDspService.process(
        master_out: master_out,
        left: left_samples,
        right: right_samples,
        sample_rate: sample_rate,
        signal_type: signal_type,
        frames: frames
      )

      render json: payload, status: :ok
    end

    private

      def resolve_master_out_for_show
        if user_signed_in?
          project = resolve_workstation_project!
          return nil unless authorize_project_access!(project, write: false)

          return project.master_out_state
        end

        {
          "master_volume_db" => 0.0,
          "master_dsp" => Project::DEFAULT_MASTER_DSP_CONFIG.deep_dup
        }
      end

      def extract_master_out_payload
        return {} unless params[:master_out].present?

        permitted = params.expect(
          master_out: [
            :master_volume_db,
            { master_dsp: WorkstationController::MASTER_DSP_PERMITTED_KEYS }
          ]
        )
        permitted.to_h
      end

      def resolve_sample_rate
        raw = params[:sample_rate]
        return 48_000.0 if raw.blank?

        raw.to_f.clamp(22_050.0, 384_000.0)
      end
  end
end
