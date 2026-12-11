# frozen_string_literal: true

class AddProjectToSoundLibraryItems < ActiveRecord::Migration[8.1]
  def change
    add_reference :sound_library_items, :project, null: true, foreign_key: { on_delete: :nullify }
    add_index :sound_library_items, [ :user_id, :project_id, :created_at ], name: "index_sound_library_items_on_user_project_created_at"
  end
end
