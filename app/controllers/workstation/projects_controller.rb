# frozen_string_literal: true

module Workstation
  class ProjectsController < ApplicationController
    include ProjectAclEnforcement
    include WorkstationStateLoader

    before_action :authenticate_user!
    before_action :set_project, only: [ :switch, :update, :destroy ]

    def index
      projects = current_user.accessible_projects.to_a
      track_counts = Track.where(project_id: projects.map(&:id)).group(:project_id).count

      render json: {
        ok: true,
        active_project_uuid: session[:active_workstation_project_uuid],
        projects: projects.map { |p| serialize_project_summary(p, track_count: track_counts[p.id] || 0) }
      }
    end

    def create
      permitted = params.expect(
        project: [
          :name,
          :project_type,
          :bpm,
          :time_signature_numerator,
          :time_signature_denominator,
          :description,
          :seed_starter_tracks
        ]
      )

      project_type = permitted[:project_type].to_s.downcase
      project_type = "beat" unless Project::PROJECT_TYPES.key?(project_type)
      meta = Project::PROJECT_TYPES[project_type]

      bpm_val = permitted[:bpm].present? ? permitted[:bpm].to_f.clamp(40.0, 240.0).round(2) : meta[:default_bpm]
      ts_num = permitted[:time_signature_numerator].present? ? permitted[:time_signature_numerator].to_i.clamp(2, 12) : meta[:time_signature_numerator]
      ts_den = permitted[:time_signature_denominator].present? ? permitted[:time_signature_denominator].to_i : meta[:time_signature_denominator]
      ts_den = 4 unless [ 2, 4, 8, 16 ].include?(ts_den)
      seed_tracks = permitted.key?(:seed_starter_tracks) ? ActiveModel::Type::Boolean.new.cast(permitted[:seed_starter_tracks]) : true

      @project = Project.new(
        user: current_user,
        name: permitted[:name].to_s.strip.presence || "Untitled #{meta[:label]}",
        project_type: project_type,
        description: permitted[:description].to_s.strip.slice(0, 500).presence,
        bpm: bpm_val,
        time_signature_numerator: ts_num,
        time_signature_denominator: ts_den,
        ppqn: 960,
        sample_rate: 48000,
        root_note: 60,
        scale_name: "chromatic",
        master_volume_db: 0.0,
        swing_amount: 0.0,
        workspace_mode: "daw",
        theme_name: "midnight"
      )

      if @project.save
        @project.seed_template_content!(seed_tracks: seed_tracks, author: current_user.username)
        current_user.merge_workstation_ui_preferences!(@project.default_workstation_ui_state, @project.uuid)
        session[:active_workstation_project_uuid] = @project.uuid

        respond_to do |format|
          format.json do
            render json: {
              ok: true,
              project: serialize_project_summary(@project, track_count: @project.tracks.count)
            }, status: :created
          end
          format.html { redirect_to root_path, status: :see_other }
          format.turbo_stream do
            load_workstation_state
            render turbo_stream: turbo_stream.replace(
              "jaku_workstation",
              template: "workstation/index",
              layout: false
            )
          end
        end
      else
        respond_to do |format|
          format.json { render json: { ok: false, errors: @project.errors.full_messages }, status: :unprocessable_content }
          format.html { redirect_to root_path, alert: @project.errors.full_messages.to_sentence }
          format.turbo_stream { head :unprocessable_content }
        end
      end
    end

    def switch
      return unless authorize_project_access!(@project, write: false)

      session[:active_workstation_project_uuid] = @project.uuid
      @project.touch

      respond_to do |format|
        format.json do
          render json: {
            ok: true,
            project: serialize_project_summary(@project, track_count: @project.tracks.count)
          }
        end
        format.html { redirect_to root_path, status: :see_other }
        format.turbo_stream do
          load_workstation_state
          render turbo_stream: turbo_stream.replace(
            "jaku_workstation",
            template: "workstation/index",
            layout: false
          )
        end
      end
    end

    def update
      return unless authorize_project_access!(@project, write: true)

      permitted = params.expect(project: [ :name, :project_type, :description ])
      attrs = {}
      attrs[:name] = permitted[:name].to_s.strip if permitted[:name].present?
      if permitted[:project_type].present? && Project::PROJECT_TYPES.key?(permitted[:project_type].to_s)
        attrs[:project_type] = permitted[:project_type].to_s
      end
      attrs[:description] = permitted[:description].to_s.strip.slice(0, 500) if permitted.key?(:description)

      if @project.update(attrs)
        respond_to do |format|
          format.json { render json: { ok: true, project: serialize_project_summary(@project, track_count: @project.tracks.count) } }
          format.html { redirect_to root_path, status: :see_other }
        end
      else
        respond_to do |format|
          format.json { render json: { ok: false, errors: @project.errors.full_messages }, status: :unprocessable_content }
          format.html { redirect_to root_path, alert: @project.errors.full_messages.to_sentence }
        end
      end
    end

    def destroy
      return unless authorize_project_access!(@project, manage_acl: true)

      was_active = (session[:active_workstation_project_uuid] == @project.uuid)
      @project.destroy!

      if was_active
        fallback = current_user.accessible_projects.first
        session[:active_workstation_project_uuid] = fallback&.uuid
      end

      respond_to do |format|
        format.json { render json: { ok: true, deleted_id: @project.id, active_project_uuid: session[:active_workstation_project_uuid] } }
        format.html { redirect_to root_path, status: :see_other }
        format.turbo_stream do
          load_workstation_state
          render turbo_stream: turbo_stream.replace(
            "jaku_workstation",
            template: "workstation/index",
            layout: false
          )
        end
      end
    end

    private

      def set_project
        raw = params[:id].to_s
        @project =
          if raw.match?(CrdtSyncEngine::UUID_REGEX)
            Project.find_by(uuid: raw)
          else
            Project.find_by(id: raw)
          end
        head :not_found unless @project
      end

      def serialize_project_summary(project, track_count: 0)
        meta = project.project_type_meta
        bpm_float = project.bpm.to_f.round(2)
        {
          id: project.id,
          uuid: project.uuid,
          name: project.name,
          slug: project.slug,
          project_type: project.project_type,
          project_type_label: meta[:label],
          project_type_icon: meta[:icon],
          description: project.description,
          bpm: (bpm_float == bpm_float.to_i) ? bpm_float.to_i : bpm_float,
          time_signature: "#{project.time_signature_numerator}/#{project.time_signature_denominator}",
          track_count: track_count,
          updated_at: project.updated_at&.iso8601
        }
      end
  end
end
