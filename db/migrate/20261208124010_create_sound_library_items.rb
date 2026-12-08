# frozen_string_literal: true

class CreateSoundLibraryItems < ActiveRecord::Migration[8.1]
  def change
    create_table :sound_library_items do |t|
      t.references :user, null: false, foreign_key: true
      t.string :title, null: false
      t.string :kind, null: false, default: "audio"

      t.timestamps
    end

    add_index :sound_library_items, [ :user_id, :created_at ]
  end
end
