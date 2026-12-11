# frozen_string_literal: true

module Workstation
  class SoundLibraryItemsController < ApplicationController
    before_action :authenticate_user!

    def create
      target_project = resolve_target_project
      uploaded_files = extract_uploaded_files
      if uploaded_files.empty?
        return render_upload_response(
          created_items: [],
          errors: [ "Select at least one audio or MIDI file to upload." ],
          status: :unprocessable_content,
          target_project: target_project
        )
      end

      created_items = []
      errors = []

      uploaded_files.each do |uploaded_file|
        item = current_user.sound_library_items.new(project: target_project)
        item.file.attach(uploaded_file)

        if item.save
          created_items << item
        else
          filename = uploaded_file.respond_to?(:original_filename) ? uploaded_file.original_filename : "File"
          errors << "#{filename}: #{item.errors.full_messages.to_sentence}"
        end
      end

      status = created_items.any? ? :ok : :unprocessable_content
      render_upload_response(created_items: created_items, errors: errors, status: status, target_project: target_project)
    end

    def destroy
      @item = current_user.sound_library_items.find_by(id: params[:id])
      return head :not_found unless @item

      item_project_id = @item.project_id
      item_project_uuid = @item.project&.uuid
      folder_key = @item.folder_key
      @item.destroy!

      remaining_count = current_user.sound_library_items.count
      folder_remaining_count = current_user.sound_library_items.where(project_id: item_project_id).count
      is_current_project = item_project_uuid.present? && item_project_uuid == session[:active_workstation_project_uuid]

      respond_to do |format|
        format.turbo_stream do
          streams = [
            turbo_stream.remove(ActionView::RecordIdentifier.dom_id(@item)),
            turbo_stream.update("sound_browser_my_samples_count", remaining_count.to_s),
            turbo_stream.update("sound_browser_folder_count_#{folder_key}", folder_remaining_count.to_s),
            turbo_stream.update(
              "sound_browser_upload_status",
              partial: "workstation/sound_browser_upload_status",
              locals: { notice_message: "Removed #{@item.title}.", error_messages: [] }
            )
          ]

          if folder_remaining_count.zero?
            if item_project_id.nil?
              streams << turbo_stream.remove("sound_browser_folder_unassigned")
            else
              streams << turbo_stream.replace(
                "sound_browser_folder_empty_#{folder_key}",
                partial: "workstation/sound_browser_folder_empty",
                locals: { folder_key: folder_key, is_current: is_current_project, hidden: false }
              )
            end
          end

          if remaining_count.zero?
            streams << turbo_stream.replace(
              "sound_browser_empty_state",
              partial: "workstation/sound_browser_empty_state",
              locals: { hidden: false }
            )
          end

          render turbo_stream: streams
        end
        format.html { redirect_to root_path }
      end
    end

    private

      def resolve_target_project
        raw_project_id =
          if params[:sound_library_item].respond_to?(:[]) && params[:sound_library_item][:project_id].present?
            params[:sound_library_item][:project_id]
          elsif params[:project_id].present?
            params[:project_id]
          end

        if raw_project_id.present?
          return current_user.accessible_projects.find_by(id: raw_project_id)
        end

        if session[:active_workstation_project_uuid].present?
          current_user.accessible_projects.find_by(uuid: session[:active_workstation_project_uuid])
        end
      end

      def extract_uploaded_files
        return [] if params[:sound_library_item].blank?

        raw_item = params[:sound_library_item]
        if raw_item.respond_to?(:[]) && raw_item[:file].present?
          return [ raw_item[:file] ].reject(&:blank?)
        end

        permitted = params.expect(sound_library_item: [ :project_id, { files: [] } ])
        Array(permitted[:files]).reject(&:blank?)
      end

      def render_upload_response(created_items:, errors:, status:, target_project: nil)
        total_count = current_user.sound_library_items.count
        folder_key = SoundLibraryItem.folder_key_for(target_project&.id)
        folder_list_dom_id = "sound_browser_folder_items_#{folder_key}"
        folder_count_dom_id = "sound_browser_folder_count_#{folder_key}"
        folder_empty_dom_id = "sound_browser_folder_empty_#{folder_key}"
        folder_count = current_user.sound_library_items.where(project_id: target_project&.id).count

        notice_message =
          if created_items.any?
            destination = target_project ? target_project.name : "My Samples"
            "Uploaded #{created_items.size} #{'file'.pluralize(created_items.size)} to #{destination}."
          end

        respond_to do |format|
          format.json do
            render json: {
              status: created_items.any? ? "ok" : "error",
              total_count: total_count,
              folder_key: folder_key,
              folder_list_dom_id: folder_list_dom_id,
              folder_count_dom_id: folder_count_dom_id,
              folder_empty_dom_id: folder_empty_dom_id,
              folder_count: folder_count,
              notice: notice_message,
              errors: errors,
              items: created_items.map do |item|
                {
                  id: item.id,
                  project_id: item.project_id,
                  title: item.title,
                  kind: item.kind,
                  subtitle: item.subtitle_label,
                  url: item.file.attached? ? rails_blob_path(item.file, disposition: "inline", only_path: true) : nil,
                  card_html: render_to_string(
                    partial: "workstation/sound_library_item_card",
                    formats: [ :html ],
                    locals: { item: item, visible: true }
                  )
                }
              end
            }, status: status
          end
          format.turbo_stream do
            streams = []

            created_items.each do |item|
              streams << turbo_stream.prepend(
                folder_list_dom_id,
                partial: "workstation/sound_library_item_card",
                locals: { item: item, visible: true }
              )
            end

            if created_items.any?
              streams << turbo_stream.replace(
                folder_empty_dom_id,
                partial: "workstation/sound_browser_folder_empty",
                locals: { folder_key: folder_key, is_current: target_project.present?, hidden: true }
              )
              streams << turbo_stream.replace(
                "sound_browser_empty_state",
                partial: "workstation/sound_browser_empty_state",
                locals: { hidden: true }
              )
            end

            streams << turbo_stream.update(folder_count_dom_id, folder_count.to_s)
            streams << turbo_stream.update("sound_browser_my_samples_count", total_count.to_s)
            streams << turbo_stream.update(
              "sound_browser_upload_status",
              partial: "workstation/sound_browser_upload_status",
              locals: { notice_message: notice_message, error_messages: errors }
            )

            render turbo_stream: streams, status: status
          end
          format.html { redirect_to root_path }
        end
      end
  end
end
